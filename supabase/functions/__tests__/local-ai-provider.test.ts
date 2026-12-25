import { assertEquals, assertRejects } from "@std/assert";
import { groqChat } from "../api-v1-ai/lib/providers/groq.ts";

Deno.test("groqChat uses LOCAL_AI_BASE_URL with bearer auth and falls back to Groq on error", async () => {
  const originalFetch = globalThis.fetch;
  let reservations = 0;
  const beforeCloudRequest = async () => {
    reservations++;
  };
  const calls: Array<{ url: string; auth: string | null; model: string }> = [];

  Deno.env.set("LOCAL_AI_BASE_URL", "http://100.77.25.34:8081/v1/");
  Deno.env.set("LOCAL_AI_API_KEY", "test-local-token");
  Deno.env.set("LOCAL_AI_MODEL", "Qwen4-35B-A3B-Q8_0");
  Deno.env.set("GROQ_API_KEY", "test-groq-key");

  try {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ url, auth: headers.get("Authorization"), model: body.model });

      return new Response(
        JSON.stringify({
          id: "chat-local-1",
          model: body.model,
          choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const localResult = await groqChat(
      [{ role: "user", content: "hi" }],
      "llama-3",
      0.2,
      100,
      beforeCloudRequest,
    );
    assertEquals(localResult.provider, "local");
    assertEquals(reservations, 0);
    assertEquals(localResult.model, "Qwen4-35B-A3B-Q8_0");
    assertEquals(calls[0], {
      url: "http://100.77.25.34:8081/v1/chat/completions",
      auth: "Bearer test-local-token",
      model: "Qwen4-35B-A3B-Q8_0",
    });

    // Fallback to Groq when local endpoint fails
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ url, auth: headers.get("Authorization"), model: body.model });

      if (url.startsWith("http://100.77.25.34")) {
        return new Response("down", { status: 503 });
      }
      return new Response(
        JSON.stringify({
          id: "chat-groq-1",
          model: body.model,
          choices: [{ message: { role: "assistant", content: "fallback" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const fallbackResult = await groqChat(
      [{ role: "user", content: "hi" }],
      "llama-3",
      0.2,
      100,
      beforeCloudRequest,
    );
    assertEquals(fallbackResult.provider, "groq");
    assertEquals(reservations, 1);
    assertEquals(calls[2].url, "https://api.groq.com/openai/v1/chat/completions");
    assertEquals(calls[2].auth, "Bearer test-groq-key");
    await assertRejects(
      () =>
        groqChat([], "llama-3", 0.2, 100, async () => {
          throw new Error("Cloud budget exhausted");
        }),
      Error,
      "Cloud budget exhausted",
    );
    assertEquals(calls.length, 4);
    assertEquals(calls[3].url, "http://100.77.25.34:8081/v1/chat/completions");
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.delete("LOCAL_AI_BASE_URL");
    Deno.env.delete("LOCAL_AI_API_KEY");
    Deno.env.delete("LOCAL_AI_MODEL");
    Deno.env.delete("GROQ_API_KEY");
  }
});
