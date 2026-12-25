import { assertEquals, assertRejects } from "@std/assert";
import {
  buildDeterministicQueries,
  categoryQueries,
  commonsCandidates,
  matchedCandidate,
  neutralCategoryCandidates,
  searchListingReference,
} from "../api-v1-products/lib/listing-cover-search.ts";
import { EnrichCloudBudgetExhausted } from "../_shared/ai-budget.ts";
import { ServiceUnavailableError } from "../_shared/errors.ts";
function commons(
  license = "CC0",
  host = "upload.wikimedia.org",
  attribution = "false",
) {
  return {
    query: {
      pages: {
        "42": {
          pageid: 42,
          title: "File:Fresh apples.png",
          imageinfo: [{
            url: `https://${host}/apple.png`,
            mime: "image/png",
            width: 1024,
            height: 768,
            extmetadata: {
              LicenseShortName: { value: license },
              LicenseUrl: {
                value: "https://creativecommons.org/publicdomain/zero/1.0/",
              },
              AttributionRequired: { value: attribution },
              Copyrighted: { value: "True" },
              Artist: { value: "Photographer" },
              ImageDescription: { value: "<p>Fresh apples in a bowl</p>" },
            },
          }],
        },
      },
    },
  };
}
Deno.test("Commons accepts CC0 without mandatory attribution and retains source provenance", () => {
  const candidates = commonsCandidates(commons());
  assertEquals(candidates.length, 1);
  assertEquals(candidates[0].caption, "Fresh apples in a bowl");
  assertEquals(
    candidates[0].sourcePageUrl,
    "https://commons.wikimedia.org/?curid=42",
  );
});
Deno.test("unknown or attribution-requiring licenses and foreign download hosts fail closed", () => {
  for (
    const document of [
      commons("CC BY-SA 4.0"),
      commons("All rights reserved"),
      commons("CC0", "127.0.0.1"),
      commons("CC0", "example.com"),
      commons("CC0", "upload.wikimedia.org", "true"),
    ]
  ) assertEquals(commonsCandidates(document), []);
});
Deno.test("AI cannot select an unknown page, low confidence or invalid numeric score", () => {
  const candidates = commonsCandidates(commons());
  for (
    const match of [
      { pageId: 99, confidence: 1 },
      { pageId: 42, confidence: 0.79 },
      { pageId: 42, confidence: NaN },
      { pageId: 42, confidence: 2 },
      { pageId: "42", confidence: 1 },
    ]
  ) assertEquals(matchedCandidate(candidates, match), null);
  assertEquals(
    matchedCandidate(candidates, { pageId: 42, confidence: 0.95 })?.candidate
      .pageId,
    42,
  );
});
Deno.test("AI search uses title plus description, ranks only licensed candidates and never asks for generation", async () => {
  let ai = 0;
  let searches = 0;
  const send = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://api.groq.com/openai/v1/chat/completions") {
      ai++;
      const body = JSON.parse(init?.body as string);
      assertEquals(
        body.messages[1].content.includes("Fresh garden apples"),
        true,
      );
      assertEquals(
        new Headers(init?.headers).get("authorization"),
        "Bearer test-only",
      );
      return Promise.resolve(
        Response.json({
          choices: [{
            finish_reason: "stop",
            message: {
              content: JSON.stringify(
                ai === 1
                  ? {
                    query: "fresh apples",
                    fallbackQuery: "apples",
                    categoryOnly: false,
                  }
                  : { pageId: 42, confidence: 0.96 },
              ),
            },
          }],
        }),
      );
    }
    searches++;
    assertEquals(new URL(url).hostname, "commons.wikimedia.org");
    assertEquals(new Headers(init?.headers).has("authorization"), false);
    assertEquals(init?.redirect, "error");
    return Promise.resolve(Response.json(commons()));
  }) as typeof fetch;
  const result = await searchListingReference({
    title: "Apples",
    description: "Fresh garden apples",
    postType: "food",
    images: [],
  }, { apiKey: "test-only", fetch: send });
  assertEquals(result.candidate.pageId, 42);
  assertEquals(result.scope, "subject");
  assertEquals(ai, 2);
  assertEquals(searches, 1);
});
Deno.test("AI outage is retryable and cannot become a fabricated cover", async () => {
  await assertRejects(
    () =>
      searchListingReference(
        { title: "Apples", postType: "food", images: [] },
        {
          apiKey: "test-only",
          fetch: (() =>
            Promise.resolve(
              new Response("Unavailable", { status: 503 }),
            )) as typeof fetch,
        },
      ),
    ServiceUnavailableError,
  );
});

Deno.test("vague food listings cannot silently become specific meals", () => {
  const base = commonsCandidates(commons())[0];
  const meal = {
    ...base,
    pageId: 1,
    title: "File:Pancakes with honey.jpg",
    caption: "Pouring honey on pancakes with walnuts",
  };
  const neutral = {
    ...base,
    pageId: 2,
    title: "File:Groceries in a basket.jpg",
    caption: "Mixed groceries for food donation",
  };
  assertEquals(
    neutralCategoryCandidates([meal, neutral], "food").map((c) => c.pageId),
    [2],
  );
  assertEquals(neutralCategoryCandidates([meal], "wanted"), []);
});

Deno.test("category fallback rejects a specific meal before AI ranking, even if search returns it", async () => {
  let ai = 0;
  let searches = 0;
  const send = ((input: string | URL | Request) => {
    if (String(input) === "https://api.groq.com/openai/v1/chat/completions") {
      ai++;
      if (ai > 1) {
        throw Error("A specific meal must not reach category ranking");
      }
      return Promise.resolve(
        Response.json({
          choices: [{
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                query: "food",
                fallbackQuery: "food basket",
                categoryOnly: true,
              }),
            },
          }],
        }),
      );
    }
    searches++;
    const document = commons();
    document.query.pages["42"].title = "File:Pancakes with honey.png";
    document.query.pages["42"].imageinfo[0].extmetadata.ImageDescription.value =
      "Pancakes with honey and walnuts";
    return Promise.resolve(Response.json(document));
  }) as typeof fetch;
  await assertRejects(
    () =>
      searchListingReference({ title: "Rosa", postType: "food", images: [] }, {
        apiKey: "test-only",
        fetch: send,
      }),
    ServiceUnavailableError,
  );
  assertEquals(ai, 1);
  assertEquals(searches, 4);
});

Deno.test("neutral food references cannot be another organisation's sign or truck", () => {
  const base = commonsCandidates(commons())[0];
  assertEquals(
    neutralCategoryCandidates([{
      ...base,
      title: "File:Township food pantry truck.png",
      caption: "Groceries for donation",
    }], "wanted"),
    [],
  );
});
Deno.test("AI provider retry guidance is bounded and preserved", async () => {
  try {
    await searchListingReference({
      title: "Apples",
      postType: "food",
      images: [],
    }, {
      apiKey: "test-only",
      fetch: (() =>
        Promise.resolve(
          new Response("limited", {
            status: 429,
            headers: { "retry-after": "90" },
          }),
        )) as typeof fetch,
    });
    throw Error("Expected provider rejection");
  } catch (error) {
    assertEquals(error instanceof ServiceUnavailableError, true);
    assertEquals((error as ServiceUnavailableError).retryAfterMs, 90_000);
    assertEquals((error as Error).message.includes("429"), true);
  }
});

Deno.test("identical neutral candidates reuse ranking across name-only listings without caching licenses", async () => {
  let ai = 0;
  let queries = 0;
  let ranks = 0;
  let licensed = true;
  const send = ((input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === "https://api.groq.com/openai/v1/chat/completions") {
      ai++;
      const body = JSON.parse(init?.body as string);
      const data = JSON.parse(body.messages[1].content);
      const ranking = Array.isArray(data.candidates);
      if (ranking) ranks++;
      else queries++;
      return Promise.resolve(
        Response.json({
          choices: [{
            finish_reason: "stop",
            message: {
              content: JSON.stringify(
                ranking ? { pageId: 42, confidence: 0.96 } : {
                  query: "food basket",
                  fallbackQuery: "groceries",
                  categoryOnly: true,
                },
              ),
            },
          }],
        }),
      );
    }
    const document = commons(licensed ? "CC0" : "CC BY-SA 4.0");
    document.query.pages["42"].title = "File:Mixed vegetables for sharing.png";
    document.query.pages["42"].imageinfo[0].extmetadata.ImageDescription.value =
      "Assorted mixed vegetables for a community food basket";
    return Promise.resolve(Response.json(document));
  }) as typeof fetch;
  for (const title of ["Test Person Alpha", "Test Person Beta"]) {
    await searchListingReference({ title, postType: "wanted", images: [] }, {
      apiKey: "test-only",
      fetch: send,
    });
  }
  assertEquals(queries, 2);
  assertEquals(ranks, 1);
  assertEquals(ai, 3);
  licensed = false;
  await assertRejects(
    () =>
      searchListingReference({
        title: "Test Person Gamma",
        postType: "wanted",
        images: [],
      }, {
        apiKey: "test-only",
        fetch: send,
      }),
    ServiceUnavailableError,
  );
  assertEquals(ranks, 1);
});

Deno.test("neutral grocery references reject museum artifacts and depictions", () => {
  const base = commonsCandidates(commons())[0];
  const grocery = {
    ...base,
    pageId: 2,
    title: "File:Mixed groceries in a basket.jpg",
    caption: "A basket of real mixed groceries",
  };
  const artifacts = [
    {
      ...base,
      title: "File:Basket of food MET 183134.jpg",
      caption: "Italian, Naples; Crèche accessory; Crèche",
    },
    {
      ...base,
      title: "File:Food basket.jpg",
      caption: "Miniature replica in a museum",
    },
    {
      ...base,
      title: "File:Mixed vegetables.jpg",
      caption: "Still life painting of assorted vegetables",
    },
    {
      ...base,
      title: "File:Household supplies.jpg",
      caption: "Toy household donation supplies",
    },
  ];
  for (const category of ["food", "wanted", "household"]) {
    assertEquals(neutralCategoryCandidates(artifacts, category), []);
  }
  assertEquals(
    neutralCategoryCandidates([grocery], "food").map((item) => item.pageId),
    [2],
  );
});

Deno.test("neutral food baskets need explicit real supplies evidence", () => {
  const base = commonsCandidates(commons())[0];
  const ancient = {
    ...base,
    title: "File:Basket Containing Food Items (10112842433).jpg",
    caption:
      "Mawangdui Han Tombs, Changsha, Hunan. Complete indexed photo collection at WorldHistoryPics.com.",
  };
  const unspecified = {
    ...base,
    title: "File:Basket of food.jpg",
    caption: "",
  };
  const groceries = {
    ...base,
    pageId: 3,
    title: "File:Food basket.jpg",
    caption: "Mixed vegetables and canned food for donation",
  };
  assertEquals(neutralCategoryCandidates([ancient, unspecified], "food"), []);
  assertEquals(
    neutralCategoryCandidates([groceries], "food").map((item) => item.pageId),
    [3],
  );
});

Deno.test("neutral fresh-produce photos remain eligible without accepting unrelated supplies", () => {
  const base = commonsCandidates(commons())[0];
  const produce = {
    ...base,
    pageId: 4,
    title: "File:Fresh Vegetable Produce (Unsplash).jpg",
    caption: "Fresh farm vegetables",
  };
  const unrelated = {
    ...base,
    title: "File:Fresh paint.jpg",
    caption: "Household supplies",
  };
  assertEquals(
    neutralCategoryCandidates([produce], "food").map((item) => item.pageId),
    [4],
  );
  assertEquals(neutralCategoryCandidates([unrelated], "food"), []);
});

Deno.test("verified public-domain subjects are found after the CC0-only pass has no match", async () => {
  let ai = 0;
  let searches = 0;
  const send = ((input: string | URL | Request) => {
    if (String(input) === "https://api.groq.com/openai/v1/chat/completions") {
      ai++;
      return Promise.resolve(
        Response.json({
          choices: [{
            finish_reason: "stop",
            message: {
              content: JSON.stringify(
                ai === 1
                  ? {
                    query: "dressed herring",
                    fallbackQuery: "herring salad",
                    categoryOnly: false,
                  }
                  : { pageId: 42, confidence: 0.99 },
              ),
            },
          }],
        }),
      );
    }
    searches++;
    const url = new URL(String(input));
    if (url.searchParams.get("gsrsearch")?.includes("incategory:CC-Zero")) {
      return Promise.resolve(Response.json({ query: { pages: {} } }));
    }
    assertEquals(url.searchParams.get("gsrlimit"), "20");
    const document = commons("Public domain");
    document.query.pages["42"].title = "File:Selidi pod shuboi.jpg";
    document.query.pages["42"].imageinfo[0].extmetadata.Copyrighted.value = "False";
    document.query.pages["42"].imageinfo[0].extmetadata.ImageDescription.value = "Dressed herring";
    return Promise.resolve(Response.json(document));
  }) as typeof fetch;
  const result = await searchListingReference({
    title: "Сельдь под шубой",
    postType: "food",
    images: [],
  }, { apiKey: "test-only", fetch: send });
  assertEquals(result.candidate.license, "Public domain");
  assertEquals(searches, 3);
  assertEquals(ai, 2);
});
Deno.test("a public-domain label cannot bypass copyright or attribution checks", () => {
  assertEquals(commonsCandidates(commons("Public domain")), []);
  const valid = commons("Public domain");
  valid.query.pages["42"].imageinfo[0].extmetadata.Copyrighted.value = "False";
  assertEquals(commonsCandidates(valid).length, 1);
  valid.query.pages["42"].imageinfo[0].extmetadata.AttributionRequired.value = "True";
  assertEquals(commonsCandidates(valid), []);
});

Deno.test("Groq rate limits fall back to licensed search using the listing subject", async () => {
  const searchedUrls: string[] = [];
  const send = ((input: string | URL | Request) => {
    const url = String(input);
    searchedUrls.push(url);
    if (url.startsWith("https://api.groq.com/")) {
      return Promise.resolve(new Response(null, { status: 429 }));
    }
    const document = {
      query: {
        pages: {
          "101": {
            pageid: 101,
            title: "File:Apples in a crate.jpg",
            imageinfo: [
              {
                url: "https://upload.wikimedia.org/crate.jpg",
                mime: "image/jpeg",
                width: 1024,
                height: 768,
                extmetadata: {
                  LicenseShortName: { value: "CC0" },
                  AttributionRequired: { value: "false" },
                  Artist: { value: "Photographer" },
                  ImageDescription: { value: "Organic gala apples in wooden box" },
                },
              },
            ],
          },
          "102": {
            pageid: 102,
            title: "File:Honeycrisp apples fresh.jpg",
            imageinfo: [
              {
                url: "https://upload.wikimedia.org/honeycrisp.jpg",
                mime: "image/jpeg",
                width: 1200,
                height: 900,
                extmetadata: {
                  LicenseShortName: { value: "CC0" },
                  AttributionRequired: { value: "false" },
                  Artist: { value: "Gardener" },
                  ImageDescription: { value: "Freshly harvested honeycrisp apples from orchard" },
                },
              },
            ],
          },
        },
      },
    };
    return Promise.resolve(Response.json(document));
  }) as typeof fetch;

  const result = await searchListingReference(
    {
      title: "Apples contact@example.org",
      description: "Crisp honeycrisp apples from our orchard",
      postType: "food",
      images: [],
    },
    { apiKey: "test-only", fetch: send },
  );

  assertEquals(result.candidate.pageId, 102);
  assertEquals(result.candidate.title, "File:Honeycrisp apples fresh.jpg");
  assertEquals(result.model, "commons-search-v1");
  assertEquals(result.scope, "subject");
  assertEquals(result.confidence >= 0.85, true);
  assertEquals(searchedUrls.length >= 2, true);
  assertEquals(searchedUrls.some((url) => url.includes("example")), false);
  await assertRejects(
    () =>
      searchListingReference(
        { title: "Sunflower seeds", postType: "food", images: [] },
        { apiKey: "test-only", fetch: send },
      ),
    ServiceUnavailableError,
    "HTTP 429",
  );
});

Deno.test("deduplication: candidate exclusions filter out already used covers and select distinct candidates", async () => {
  const send = (() => {
    const document = {
      query: {
        pages: {
          "101": {
            pageid: 101,
            title: "File:Red delicious apples.jpg",
            imageinfo: [
              {
                url: "https://upload.wikimedia.org/red-apple.jpg",
                mime: "image/jpeg",
                width: 1024,
                height: 768,
                extmetadata: {
                  LicenseShortName: { value: "CC0" },
                  AttributionRequired: { value: "false" },
                  Artist: { value: "Photographer A" },
                  ImageDescription: { value: "Fresh red delicious apples on table" },
                },
              },
            ],
          },
          "102": {
            pageid: 102,
            title: "File:Honeycrisp apples fresh.jpg",
            imageinfo: [
              {
                url: "https://upload.wikimedia.org/honeycrisp.jpg",
                mime: "image/jpeg",
                width: 1200,
                height: 900,
                extmetadata: {
                  LicenseShortName: { value: "CC0" },
                  AttributionRequired: { value: "false" },
                  Artist: { value: "Gardener" },
                  ImageDescription: { value: "Freshly harvested honeycrisp apples from orchard" },
                },
              },
            ],
          },
        },
      },
    };
    return Promise.resolve(Response.json(document));
  }) as typeof fetch;

  // When pageId 102 is already used by an existing listing, it must be excluded to prevent duplicate placeholders
  const result = await searchListingReference(
    {
      title: "Apples",
      description: "Crisp honeycrisp apples from our orchard",
      postType: "food",
      images: [],
      excludePageIds: [102],
    },
    { fetch: send },
  );

  // Successfully selects the distinct, non-duplicate candidate 101!
  assertEquals(result.candidate.pageId, 101);
  assertEquals(result.candidate.title, "File:Red delicious apples.jpg");
});

Deno.test("category query pools widen the shared search surface without dropping the tuned prefix", () => {
  const fridge = categoryQueries("fridge");
  const food = categoryQueries("food");
  const household = categoryQueries("household");
  assertEquals(fridge.slice(0, 2), ["community refrigerator", "food pantry"]);
  assertEquals(food.slice(0, 2), ["fresh produce", "food basket"]);
  assertEquals(household.slice(0, 2), ["household items", "community sharing"]);
  for (const pool of [fridge, food, household]) {
    assertEquals(new Set(pool).size, pool.length, "duplicate query in pool");
    assertEquals(pool.length >= 3, true, "pool must widen beyond the shared pair");
  }
  // Tokenless rows keep categoryOnly semantics and now draw from the pool.
  const built = buildDeterministicQueries({
    title: "Jo",
    postType: "food",
    images: [],
  });
  assertEquals(built.categoryOnly, true);
  assertEquals(built.queries, food);
});

Deno.test("category-only search recovers when the historical shared queries are exhausted (t_73e299f5)", async () => {
  // The December burst drained the fixed "fresh produce"/"food basket"
  // candidate sets against the most-recent-200 exclusion window; a widened
  // pool query must still supply a licensed neutral candidate.
  const searches: string[] = [];
  const document = (pageId: number, title: string, description: string) => ({
    query: {
      pages: {
        [String(pageId)]: {
          pageid: pageId,
          title,
          imageinfo: [{
            url: `https://upload.wikimedia.org/wikipedia/commons/f/f1/Page${pageId}.jpg`,
            mime: "image/jpeg",
            width: 1024,
            height: 768,
            extmetadata: {
              LicenseShortName: { value: "CC0" },
              LicenseUrl: { value: "https://creativecommons.org/publicdomain/zero/1.0/" },
              AttributionRequired: { value: "false" },
              Copyrighted: { value: "True" },
              Artist: { value: "Photographer" },
              ImageDescription: { value: description },
            },
          }],
        },
      },
    },
  });
  const send = ((input: string | URL | Request) => {
    const query = new URL(String(input)).searchParams.get("gsrsearch") ?? "";
    searches.push(query);
    if (query.startsWith("fresh produce") || query.startsWith("food basket")) {
      // Historical shared queries: every candidate sits inside the exclusion window.
      return Promise.resolve(
        Response.json(document(900, "File:Fresh produce basket.jpg", "Fresh produce baskets")),
      );
    }
    return Promise.resolve(
      Response.json(
        document(901, "File:Fresh farm produce stand.jpg", "Farm produce at a community market"),
      ),
    );
  }) as typeof fetch;
  const match = await searchListingReference(
    { title: "Jo", postType: "food", images: [], excludePageIds: [900] },
    { fetch: send },
  );
  assertEquals(match.candidate.pageId, 901);
  assertEquals(match.scope, "category");
  assertEquals(match.model, "commons-search-v1");
  // The CC0 pass walks the widened pool in order and stops at the fresh
  // candidate; total Commons calls stay inside the pre-fix attempt budget.
  assertEquals(searches.length, 3);
});

Deno.test("category-only public-domain pass rotates onto fresh pool queries (t_73e299f5)", async () => {
  // Every CC0 candidate is excluded; the PD pass must draw the NEXT pool
  // queries (not a repeat of the CC0 pass) and can still find a match.
  const searches: string[] = [];
  const send = ((input: string | URL | Request) => {
    const url = new URL(String(input));
    const query = url.searchParams.get("gsrsearch") ?? "";
    searches.push(query);
    const cc0Pass = query.includes("incategory:CC-Zero");
    if (!cc0Pass && query.startsWith("mixed vegetables")) {
      const document = {
        query: {
          pages: {
            "902": {
              pageid: 902,
              title: "File:Mixed vegetables for sharing.jpg",
              imageinfo: [{
                url: "https://upload.wikimedia.org/wikipedia/commons/f/f1/Page902.jpg",
                mime: "image/jpeg",
                width: 1024,
                height: 768,
                extmetadata: {
                  LicenseShortName: { value: "Public domain" },
                  AttributionRequired: { value: "false" },
                  Copyrighted: { value: "False" },
                  Artist: { value: "Photographer" },
                  ImageDescription: { value: "Mixed vegetables donated to a community pantry" },
                },
              }],
            },
          },
        },
      };
      return Promise.resolve(Response.json(document));
    }
    // CC0 pass (and any other PD query): only the excluded historical candidate.
    const document = {
      query: {
        pages: {
          "900": {
            pageid: 900,
            title: "File:Fresh produce basket.jpg",
            imageinfo: [{
              url: "https://upload.wikimedia.org/wikipedia/commons/f/f1/Page900.jpg",
              mime: "image/jpeg",
              width: 1024,
              height: 768,
              extmetadata: {
                LicenseShortName: { value: "CC0" },
                LicenseUrl: { value: "https://creativecommons.org/publicdomain/zero/1.0/" },
                AttributionRequired: { value: "false" },
                Copyrighted: { value: "True" },
                Artist: { value: "Photographer" },
                ImageDescription: { value: "Fresh produce baskets" },
              },
            }],
          },
        },
      },
    };
    return Promise.resolve(Response.json(document));
  }) as typeof fetch;
  const match = await searchListingReference(
    { title: "Jo", postType: "food", images: [], excludePageIds: [900] },
    { fetch: send },
  );
  assertEquals(match.candidate.pageId, 902);
  assertEquals(match.candidate.license, "Public domain");
  assertEquals(match.scope, "category");
  // 3 CC0 attempts (all excluded) + the first PD rotation query hits.
  assertEquals(searches.length, 4);
});

Deno.test("Studio cover search and ranking leave cloud quota untouched", async () => {
  const studio = {
    LOCAL_AI_BASE_URL: "http://studio.test/v1/",
    LOCAL_AI_API_KEY: "studio-test-key",
    LOCAL_AI_MODEL: "studio-test-model",
  };
  const previous = Object.keys(studio).map((name) => [name, Deno.env.get(name)] as const);
  let studioCalls = 0;
  try {
    for (const [name, value] of Object.entries(studio)) Deno.env.set(name, value);
    const result = await searchListingReference(
      {
        title: "Manzanas del jardín",
        description: "Manzanas frescas",
        postType: "food",
        images: [],
      },
      {
        apiKey: "cloud-test-key",
        beforeCloudRequest: () => Promise.reject(new Error("Cloud quota must stay unchanged")),
        fetch: (url, init) => {
          if (String(url) === "http://studio.test/v1/chat/completions") {
            assertEquals(new Headers(init?.headers).get("authorization"), "Bearer studio-test-key");
            assertEquals(JSON.parse(String(init?.body)).model, "studio-test-model");
            const decision = ++studioCalls === 1
              ? { query: "garden apples", fallbackQuery: "apples", categoryOnly: false }
              : { pageId: 42, confidence: 0.97 };
            return Promise.resolve(Response.json({
              choices: [{ finish_reason: "stop", message: { content: JSON.stringify(decision) } }],
            }));
          }
          assertEquals(new URL(String(url)).hostname, "commons.wikimedia.org");
          return Promise.resolve(Response.json(commons()));
        },
      },
    );
    assertEquals(studioCalls, 2);
    assertEquals(result.model, "studio-test-model");
    assertEquals(result.candidate.pageId, 42);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
});

Deno.test("exhausted enrichment budget skips Groq and still tries public Commons", async () => {
  const requests: string[] = [];
  let reservations = 0;
  await assertRejects(
    () =>
      searchListingReference({ title: "Fresh apples", postType: "food", images: [] }, {
        apiKey: "test-key",
        beforeCloudRequest: () => {
          reservations++;
          return Promise.reject(new EnrichCloudBudgetExhausted());
        },
        fetch: (url) => {
          requests.push(new URL(String(url)).hostname);
          return Promise.resolve(Response.json({ query: { pages: {} } }));
        },
      }),
    EnrichCloudBudgetExhausted,
  );
  assertEquals(reservations, 1);
  assertEquals([...new Set(requests)], ["commons.wikimedia.org"]);
});
