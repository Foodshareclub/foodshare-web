/**
 * Contract tests for the forum server-action envelope + auth boundary
 * (src/app/actions/forum.ts), following the crm / campaigns / analytics-data pattern.
 * Test-only: this card edits no action source.
 *
 * The contract pinned here:
 *
 *  - envelope: forum.ts predates the typed ServerActionResult helpers — every
 *    export resolves (never throws) an inline `{ success: boolean, ... }`
 *    object whose failure branch carries a PLAIN STRING `error` message (no
 *    `{ message, code }` object, no error codes). Success payloads vary per
 *    export: createForumPost `{ id, slug }` (both taken from the insert's
 *    select), createForumPostFast `{ slug }` (server-generated, time-suffixed),
 *    addComment `{ comment }` (a locally-shaped ForumComment), toggleForumLike
 *    `{ isLiked }`; update/delete/deleteComment are bare `{ success: true }`.
 *    Exact key sets are pinned with toStrictEqual / Object.keys so the shapes
 *    cannot drift silently.
 *
 *  - auth boundary: every export opens with createClient() + auth.getUser()
 *    and rejects an unauthenticated caller with
 *    `{ success: false, error: "Not authenticated" }` (toggleForumLike also
 *    carries `isLiked: false`) BEFORE any DB op, admin check, or cache
 *    invalidation.
 *
 *  - authz: updateForumPost is OWNER-ONLY — it never consults admin-check, so
 *    even an admin non-owner is rejected, and a missing post is rejected with
 *    the same ownership message (undefined owner !== user.id). deleteForumPost
 *    and deleteComment run checkUserIsAdmin(user.id) in parallel with the
 *    ownership select and admit owner OR admin; non-owner non-admin is
 *    rejected before any delete. An admin deleting a MISSING comment succeeds
 *    with no cache invalidation (forum_id unknown).
 *
 *  - error paths: db failures surface the db message verbatim in `error`;
 *    toggleForumLike's error branch reports the state the like would have
 *    reached (unlike-error -> isLiked: true, like-error -> isLiked: false) and
 *    never invalidates. Rejections and errors never invalidate cache tags.
 *
 *  - side effects on success: invalidateTag with CACHE_TAGS literals pinned as
 *    strings ("forum", "forum-post-<id>", "forum-comments-<id>").
 *    createForumPost parses a numeric category (non-numeric/missing -> null),
 *    defaults postType to "discussion", nulls a missing image, and stamps
 *    forum_published: true; createForumPostFast passes categoryId through
 *    unparsed and richContent through (missing -> null); updateForumPost sets
 *    is_edited + an ISO updated_at stamp.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

type Row = Record<string, unknown>;
type ResponderData = Row | Row[] | null;
interface DbError {
  message: string;
  code?: string;
}
interface OpCall {
  table: string;
  op: string;
  payload?: Record<string, unknown>;
  filters: Array<[string, unknown]>;
}

const USER_ID = "user-1";
const OTHER_USER_ID = "other-user-1";
const POST_ID = 7;
const COMMENT_ID = 42;
const CREATED_AT = "2026-12-27T10:00:00.000Z";

const state = {
  user: null as { id: string } | null,
  userError: null as { message: string } | null,
  isAdmin: false,
  getUserCalls: 0,
  adminCheckCalls: 0,
  adminCheckedWith: [] as string[],
  ops: [] as OpCall[],
  invalidateCalls: [] as string[],
  responder: (_call: OpCall) => ({ data: null, error: null }) as { data: ResponderData; error: DbError | null },
};

function resetState() {
  state.user = { id: USER_ID };
  state.userError = null;
  state.isAdmin = false;
  state.getUserCalls = 0;
  state.adminCheckCalls = 0;
  state.adminCheckedWith = [];
  state.ops = [];
  state.invalidateCalls = [];
  state.responder = () => ({ data: null, error: null });
}

// The fake query chain records the operation and resolves terminal calls
// (single() or a bare await) through state.responder.
function makeChain(table: string) {
  const call: OpCall = { table, op: "", filters: [] };
  const chain: Record<string, unknown> = {};
  const reg = (op: string, ...args: unknown[]) => {
    if (call.op === "") {
      // First terminal-introducing method of this chain: record once. Later
      // chained calls (select/eq after insert/update) enrich the same op.
      call.op = op;
      if (op === "insert" || op === "update") call.payload = args[0] as Record<string, unknown>;
      state.ops.push(call);
    }
    return chain;
  };
  chain.select = (...args: unknown[]) => reg("select", ...args);
  chain.insert = (...args: unknown[]) => reg("insert", ...args);
  chain.update = (...args: unknown[]) => reg("update", ...args);
  chain.delete = () => reg("delete");
  chain.eq = (column: string, value: unknown) => {
    call.filters.push([column, value]);
    return chain;
  };
  chain.single = () => Promise.resolve(state.responder(call));
  // Bare `await chain` (delete().eq(), update().eq(), insert()) resolves the same way.
  chain.then = (
    onfulfilled: (value: { data: ResponderData; error: DbError | null }) => unknown,
    onrejected?: (reason: unknown) => unknown,
  ) => Promise.resolve(state.responder(call)).then(onfulfilled, onrejected);
  return chain;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => ({
    auth: {
      getUser: mock(async () => {
        state.getUserCalls += 1;
        return { data: { user: state.user }, error: state.userError };
      }),
    },
    from: (table: string) => makeChain(table),
  })),
}));

// The admin check is mocked at its module boundary: the tests pin how forum.ts
// REACTS to each admin outcome, not admin-check's internals. forum.ts imports
// only checkUserIsAdmin from this module.
mock.module("@/lib/data/admin-check", () => ({
  checkUserIsAdmin: mock(async (userId: string) => {
    state.adminCheckCalls += 1;
    state.adminCheckedWith.push(userId);
    return {
      isAdmin: state.isAdmin,
      isSuperAdmin: false,
      roles: state.isAdmin ? ["admin"] : [],
      userId,
    };
  }),
}));

// cache-invalidation imports "server-only"; mocked so the tag spy is observable
// without pulling the server-only module into the test runtime.
mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: mock((tag: string) => {
    state.invalidateCalls.push(tag);
  }),
}));

const {
  createForumPost,
  createForumPostFast,
  updateForumPost,
  deleteForumPost,
  addComment,
  deleteComment,
  toggleForumLike,
} = await import("@/app/actions/forum");

function postForm(entries: Record<string, string> = {}): FormData {
  const form = new FormData();
  form.set("title", "My Great Post");
  form.set("content", "Hello forum");
  form.set("category", "12");
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

function commentForm(content = "Nice post!"): FormData {
  const form = new FormData();
  form.set("content", content);
  return form;
}

const fastData = {
  title: "My Great Post",
  content: "Hello forum",
  categoryId: 12,
  postType: "discussion",
};

function mutatingOps(): OpCall[] {
  return state.ops.filter((op) => op.op === "insert" || op.op === "update" || op.op === "delete");
}

/** Every export invoked unauthenticated, paired with its exact rejection object. */
const unauthenticatedActions: Array<[string, () => Promise<unknown>, Record<string, unknown>]> = [
  ["createForumPost", () => createForumPost(postForm()), { success: false, error: "Not authenticated" }],
  ["createForumPostFast", () => createForumPostFast(fastData), { success: false, error: "Not authenticated" }],
  ["updateForumPost", () => updateForumPost(POST_ID, postForm()), { success: false, error: "Not authenticated" }],
  ["deleteForumPost", () => deleteForumPost(POST_ID), { success: false, error: "Not authenticated" }],
  ["addComment", () => addComment(POST_ID, commentForm()), { success: false, error: "Not authenticated" }],
  ["deleteComment", () => deleteComment(COMMENT_ID), { success: false, error: "Not authenticated" }],
  ["toggleForumLike", () => toggleForumLike(POST_ID), { success: false, isLiked: false, error: "Not authenticated" }],
];

/** Every export's main mutating op failing, paired with the verbatim db message. */
const dbErrorActions: Array<[string, () => Promise<unknown>]> = [
  [
    "createForumPost",
    () => {
      state.responder = () => ({ data: null, error: { message: "db down" } });
      return createForumPost(postForm());
    },
  ],
  [
    "createForumPostFast",
    () => {
      state.responder = () => ({ data: null, error: { message: "db down" } });
      return createForumPostFast(fastData);
    },
  ],
  [
    "updateForumPost",
    () => {
      state.responder = (call) =>
        call.op === "select"
          ? { data: { profile_id: USER_ID }, error: null }
          : { data: null, error: { message: "db down" } };
      return updateForumPost(POST_ID, postForm());
    },
  ],
  [
    "deleteForumPost",
    () => {
      state.responder = (call) =>
        call.op === "select"
          ? { data: { profile_id: USER_ID }, error: null }
          : { data: null, error: { message: "db down" } };
      return deleteForumPost(POST_ID);
    },
  ],
  [
    "addComment",
    () => {
      state.responder = () => ({ data: null, error: { message: "db down" } });
      return addComment(POST_ID, commentForm());
    },
  ],
  [
    "deleteComment",
    () => {
      state.responder = (call) =>
        call.op === "select"
          ? { data: { user_id: USER_ID, forum_id: POST_ID }, error: null }
          : { data: null, error: { message: "db down" } };
      return deleteComment(COMMENT_ID);
    },
  ],
];

beforeEach(() => {
  resetState();
});

describe("forum — envelope (success paths pin the exact shape)", () => {
  it("createForumPost returns { success, id, slug } from the insert select and invalidates the forum tag", async () => {
    state.responder = (call) =>
      call.op === "insert" ? { data: { id: 99, slug: "db-slug-1" }, error: null } : { data: null, error: null };

    const result = await createForumPost(postForm());

    expect(result).toStrictEqual({ success: true, id: 99, slug: "db-slug-1" });
    const insert = mutatingOps()[0];
    expect(insert.table).toBe("forum");
    expect(insert.payload).toMatchObject({
      profile_id: USER_ID,
      forum_post_name: "My Great Post",
      forum_post_description: "Hello forum",
      category_id: 12,
      post_type: "discussion",
      forum_post_image: null,
      forum_published: true,
    });
    expect(String(insert.payload?.slug)).toMatch(/^my-great-post-\d+$/);
    expect(state.invalidateCalls).toStrictEqual(["forum"]);
  });

  it("createForumPost parses a numeric category, defaults postType, and nulls a missing image", async () => {
    state.responder = (call) =>
      call.op === "insert" ? { data: { id: 99, slug: "db-slug-1" }, error: null } : { data: null, error: null };

    await createForumPost(postForm({ category: "12" }));

    const payload = mutatingOps()[0].payload;
    expect(payload?.category_id).toBe(12);
    expect(payload?.post_type).toBe("discussion");
    expect(payload?.forum_post_image).toBeNull();
  });

  it("createForumPost nulls a non-numeric or missing category", async () => {
    state.responder = (call) =>
      call.op === "insert" ? { data: { id: 99, slug: "db-slug-1" }, error: null } : { data: null, error: null };

    await createForumPost(postForm({ category: "abc" }));
    expect(mutatingOps()[0].payload?.category_id).toBeNull();

    resetState();
    state.responder = (call) =>
      call.op === "insert" ? { data: { id: 99, slug: "db-slug-1" }, error: null } : { data: null, error: null };
    const form = new FormData();
    form.set("title", "No Category");
    form.set("content", "Body");
    await createForumPost(form);
    expect(mutatingOps()[0].payload?.category_id).toBeNull();
  });

  it("createForumPostFast returns { success, slug } with a server-generated time-suffixed slug", async () => {
    const result = await createForumPostFast(fastData);

    expect(Object.keys(result).sort()).toStrictEqual(["slug", "success"]);
    expect(result.success).toBe(true);
    expect(result.slug).toMatch(/^my-great-post-\d+$/);
    const insert = mutatingOps()[0];
    expect(insert.table).toBe("forum");
    expect(insert.payload).toMatchObject({
      profile_id: USER_ID,
      forum_post_name: "My Great Post",
      forum_post_description: "Hello forum",
      rich_content: null,
      category_id: 12,
      post_type: "discussion",
      forum_post_image: null,
      forum_published: true,
    });
    expect(insert.op).toBe("insert");
    expect(state.invalidateCalls).toStrictEqual(["forum"]);
  });

  it("createForumPostFast passes richContent through and stamps a generated slug on the insert", async () => {
    const rich = { type: "doc", content: [] };
    await createForumPostFast({ ...fastData, richContent: rich, imageUrl: "https://cdn.example/i.png" });

    const payload = mutatingOps()[0].payload;
    expect(payload?.rich_content).toStrictEqual(rich);
    expect(payload?.forum_post_image).toBe("https://cdn.example/i.png");
    expect(String(payload?.slug)).toMatch(/^my-great-post-\d+$/);
  });

  it("updateForumPost returns bare { success }, stamps is_edited + updated_at, and invalidates both forum tags", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { profile_id: USER_ID }, error: null } : { data: null, error: null };

    const result = await updateForumPost(POST_ID, postForm());

    expect(result).toStrictEqual({ success: true });
    const update = mutatingOps()[0];
    expect(update.table).toBe("forum");
    expect(update.filters).toStrictEqual([["id", POST_ID]]);
    expect(update.payload).toMatchObject({
      forum_post_name: "My Great Post",
      forum_post_description: "Hello forum",
      category_id: 12,
      is_edited: true,
    });
    const stamped = String(update.payload?.forum_post_updated_at);
    expect(Number.isNaN(Date.parse(stamped))).toBe(false);
    expect(state.invalidateCalls).toStrictEqual(["forum", `forum-post-${POST_ID}`]);
  });

  it("updateForumPost leaves category_id undefined when the form carries no category", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { profile_id: USER_ID }, error: null } : { data: null, error: null };
    const form = new FormData();
    form.set("title", "T");
    form.set("content", "C");

    await updateForumPost(POST_ID, form);

    expect(mutatingOps()[0].payload?.category_id).toBeUndefined();
  });

  it("deleteForumPost returns bare { success } and invalidates the forum tag", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { profile_id: USER_ID }, error: null } : { data: null, error: null };

    const result = await deleteForumPost(POST_ID);

    expect(result).toStrictEqual({ success: true });
    expect(state.ops.map((op) => `${op.table}:${op.op}`)).toStrictEqual(["forum:select", "forum:delete"]);
    expect(state.ops[1].filters).toStrictEqual([["id", POST_ID]]);
    expect(state.invalidateCalls).toStrictEqual(["forum"]);
  });

  it("addComment returns the shaped ForumComment and invalidates post + comments tags", async () => {
    state.responder = (call) =>
      call.op === "insert"
        ? {
            data: {
              id: COMMENT_ID,
              forum_id: POST_ID,
              comment: "Nice post!",
              comment_created_at: CREATED_AT,
              user_id: USER_ID,
              profiles: [{ first_name: "Ada", second_name: "Lovelace", avatar_url: null }],
            },
            error: null,
          }
        : { data: null, error: null };

    const result = await addComment(POST_ID, commentForm());

    expect(result).toStrictEqual({
      success: true,
      comment: {
        id: "42",
        post_id: "7",
        content: "Nice post!",
        created_at: CREATED_AT,
        author_id: USER_ID,
        author: { name: "Ada Lovelace", avatar_url: null },
      },
    });
    const insert = mutatingOps()[0];
    expect(insert.table).toBe("comments");
    expect(insert.payload).toStrictEqual({ forum_id: POST_ID, comment: "Nice post!", user_id: USER_ID });
    expect(state.invalidateCalls).toStrictEqual([`forum-post-${POST_ID}`, `forum-comments-${POST_ID}`]);
  });

  it('addComment shapes author null and post_id "" when the join and forum_id are absent', async () => {
    state.responder = (call) =>
      call.op === "insert"
        ? {
            data: {
              id: 5,
              forum_id: null,
              comment: "hi",
              comment_created_at: CREATED_AT,
              user_id: USER_ID,
              profiles: null,
            },
            error: null,
          }
        : { data: null, error: null };

    const result = await addComment(POST_ID, commentForm("hi"));

    expect(result).toStrictEqual({
      success: true,
      comment: { id: "5", post_id: "", content: "hi", created_at: CREATED_AT, author_id: USER_ID, author: null },
    });
  });

  it("deleteComment returns bare { success } and invalidates the comment's post tags", async () => {
    state.responder = (call) =>
      call.op === "select"
        ? { data: { user_id: USER_ID, forum_id: POST_ID }, error: null }
        : { data: null, error: null };

    const result = await deleteComment(COMMENT_ID);

    expect(result).toStrictEqual({ success: true });
    expect(state.ops.map((op) => `${op.table}:${op.op}`)).toStrictEqual(["comments:select", "comments:delete"]);
    expect(state.ops[1].filters).toStrictEqual([["id", COMMENT_ID]]);
    expect(state.invalidateCalls).toStrictEqual([`forum-post-${POST_ID}`, `forum-comments-${POST_ID}`]);
  });

  it("toggleForumLike unliking returns { success, isLiked: false } and invalidates the post tag", async () => {
    state.responder = (call) => (call.op === "select" ? { data: { id: 5 }, error: null } : { data: null, error: null });

    const result = await toggleForumLike(POST_ID);

    expect(result).toStrictEqual({ success: true, isLiked: false });
    expect(state.ops.map((op) => `${op.table}:${op.op}`)).toStrictEqual(["likes:select", "likes:delete"]);
    expect(state.ops[0].filters).toStrictEqual([
      ["forum_id", POST_ID],
      ["profile_id", USER_ID],
    ]);
    expect(state.ops[1].filters).toStrictEqual([["id", 5]]);
    expect(state.invalidateCalls).toStrictEqual([`forum-post-${POST_ID}`]);
  });

  it("toggleForumLike liking inserts the pair and returns { success, isLiked: true }", async () => {
    state.responder = (call) => (call.op === "select" ? { data: null, error: null } : { data: null, error: null });

    const result = await toggleForumLike(POST_ID);

    expect(result).toStrictEqual({ success: true, isLiked: true });
    const insert = mutatingOps()[0];
    expect(insert.table).toBe("likes");
    expect(insert.payload).toStrictEqual({ forum_id: POST_ID, profile_id: USER_ID });
    expect(state.invalidateCalls).toStrictEqual([`forum-post-${POST_ID}`]);
  });
});

describe("forum — auth boundary (unauthenticated -> exact rejection, no side effects)", () => {
  it("rejects every export with { success: false, error: 'Not authenticated' } before any DB op", async () => {
    for (const [name, action, expected] of unauthenticatedActions) {
      resetState();
      state.user = null;

      const result = await action();

      expect(result, name).toStrictEqual(expected);
      expect(state.getUserCalls, `${name} must consult the session`).toBeGreaterThan(0);
      expect(state.ops, `${name} must not touch the db`).toHaveLength(0);
      expect(state.adminCheckCalls, `${name} must not reach the admin check`).toBe(0);
      expect(state.invalidateCalls, `${name} must not invalidate`).toHaveLength(0);
    }
  });

  it("a getUser error with no user rejects identically (the guard tests user, not error)", async () => {
    state.user = null;
    state.userError = { message: "invalid claim: 'exp' must be a number" };

    const result = await deleteForumPost(POST_ID);

    expect(result).toStrictEqual({ success: false, error: "Not authenticated" });
    expect(state.ops).toHaveLength(0);
  });
});

describe("forum — authz (owner-only update; owner-OR-admin deletes)", () => {
  it("updateForumPost rejects a non-owner with the ownership message and never consults admin-check", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { profile_id: OTHER_USER_ID }, error: null } : { data: null, error: null };

    const result = await updateForumPost(POST_ID, postForm());

    expect(result).toStrictEqual({ success: false, error: "Not authorized to edit this post" });
    expect(mutatingOps()).toHaveLength(0);
    expect(state.adminCheckCalls).toBe(0);
    expect(state.invalidateCalls).toHaveLength(0);
  });

  it("updateForumPost rejects even an admin non-owner (no admin bypass on edit)", async () => {
    state.isAdmin = true;
    state.responder = (call) =>
      call.op === "select" ? { data: { profile_id: OTHER_USER_ID }, error: null } : { data: null, error: null };

    const result = await updateForumPost(POST_ID, postForm());

    expect(result).toStrictEqual({ success: false, error: "Not authorized to edit this post" });
    expect(state.adminCheckCalls).toBe(0);
    expect(mutatingOps()).toHaveLength(0);
  });

  it("updateForumPost rejects a missing post with the ownership message (undefined owner)", async () => {
    state.responder = (call) => (call.op === "select" ? { data: null, error: null } : { data: null, error: null });

    const result = await updateForumPost(POST_ID, postForm());

    expect(result).toStrictEqual({ success: false, error: "Not authorized to edit this post" });
    expect(mutatingOps()).toHaveLength(0);
  });

  it("deleteForumPost admits the owner without admin elevation and checks admin-check with the session id", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { profile_id: USER_ID }, error: null } : { data: null, error: null };

    const result = await deleteForumPost(POST_ID);

    expect(result).toStrictEqual({ success: true });
    expect(state.adminCheckCalls).toBe(1);
    expect(state.adminCheckedWith).toStrictEqual([USER_ID]);
    expect(state.isAdmin).toBe(false);
  });

  it("deleteForumPost admits an admin deleting someone else's post", async () => {
    state.isAdmin = true;
    state.responder = (call) =>
      call.op === "select" ? { data: { profile_id: OTHER_USER_ID }, error: null } : { data: null, error: null };

    const result = await deleteForumPost(POST_ID);

    expect(result).toStrictEqual({ success: true });
    expect(mutatingOps().map((op) => `${op.table}:${op.op}`)).toContain("forum:delete");
    expect(state.invalidateCalls).toStrictEqual(["forum"]);
  });

  it("deleteForumPost rejects a non-owner non-admin before any delete", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { profile_id: OTHER_USER_ID }, error: null } : { data: null, error: null };

    const result = await deleteForumPost(POST_ID);

    expect(result).toStrictEqual({ success: false, error: "Not authorized to delete this post" });
    expect(mutatingOps()).toHaveLength(0);
    expect(state.invalidateCalls).toHaveLength(0);
  });

  it("deleteComment admits the owner and checks admin-check with the session id", async () => {
    state.responder = (call) =>
      call.op === "select"
        ? { data: { user_id: USER_ID, forum_id: POST_ID }, error: null }
        : { data: null, error: null };

    const result = await deleteComment(COMMENT_ID);

    expect(result).toStrictEqual({ success: true });
    expect(state.adminCheckedWith).toStrictEqual([USER_ID]);
  });

  it("deleteComment admits an admin deleting someone else's comment", async () => {
    state.isAdmin = true;
    state.responder = (call) =>
      call.op === "select"
        ? { data: { user_id: OTHER_USER_ID, forum_id: POST_ID }, error: null }
        : { data: null, error: null };

    const result = await deleteComment(COMMENT_ID);

    expect(result).toStrictEqual({ success: true });
    expect(mutatingOps().map((op) => `${op.table}:${op.op}`)).toContain("comments:delete");
  });

  it("deleteComment rejects a non-owner non-admin before any delete", async () => {
    state.responder = (call) =>
      call.op === "select"
        ? { data: { user_id: OTHER_USER_ID, forum_id: POST_ID }, error: null }
        : { data: null, error: null };

    const result = await deleteComment(COMMENT_ID);

    expect(result).toStrictEqual({ success: false, error: "Not authorized to delete this comment" });
    expect(mutatingOps()).toHaveLength(0);
    expect(state.invalidateCalls).toHaveLength(0);
  });

  it("deleteComment with a missing comment rejects a non-owner non-admin", async () => {
    state.responder = (call) => (call.op === "select" ? { data: null, error: null } : { data: null, error: null });

    const result = await deleteComment(COMMENT_ID);

    expect(result).toStrictEqual({ success: false, error: "Not authorized to delete this comment" });
    expect(mutatingOps()).toHaveLength(0);
  });

  it("deleteComment with a missing comment admits an admin and invalidates nothing (forum_id unknown)", async () => {
    state.isAdmin = true;
    state.responder = (call) => (call.op === "select" ? { data: null, error: null } : { data: null, error: null });

    const result = await deleteComment(COMMENT_ID);

    expect(result).toStrictEqual({ success: true });
    expect(mutatingOps().map((op) => `${op.table}:${op.op}`)).toContain("comments:delete");
    expect(state.invalidateCalls).toStrictEqual([]);
  });
});

describe("forum — error paths (every export resolves, never rejects)", () => {
  it("surfaces a db failure verbatim in the string error and never invalidates", async () => {
    for (const [name, action] of dbErrorActions) {
      resetState();

      const result = await action();

      expect(result, name).toStrictEqual({ success: false, error: "db down" });
      expect(state.invalidateCalls, `${name} must not invalidate on error`).toHaveLength(0);
    }
  });

  it("toggleForumLike's unlike-error branch reports isLiked: true (the like still stands)", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { id: 5 }, error: null } : { data: null, error: { message: "db down" } };

    const result = await toggleForumLike(POST_ID);

    expect(result).toStrictEqual({ success: false, isLiked: true, error: "db down" });
    expect(state.invalidateCalls).toHaveLength(0);
  });

  it("toggleForumLike's like-insert-error branch reports isLiked: false and never invalidates", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: null, error: null } : { data: null, error: { message: "db down" } };

    const result = await toggleForumLike(POST_ID);

    expect(result).toStrictEqual({ success: false, isLiked: false, error: "db down" });
    expect(state.invalidateCalls).toHaveLength(0);
  });
});
