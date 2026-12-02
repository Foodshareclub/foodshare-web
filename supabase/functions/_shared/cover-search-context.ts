export function coverSearchContext(
  input: { title: string; description?: string | null; postType: string; images?: string[] },
): string {
  const clean = (text: string) =>
    text
      .replace(
        /https?:\/\/\S+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
        "[contact removed]",
      )
      .replace(/(?:\+?\d[\d ()-]{6,}\d)/g, "[contact removed]")
      // deno-lint-ignore no-control-regex -- intentionally strips control characters from text sent to the AI search
      .replace(/[\u0000-\u001f]/g, " ").slice(0, 1200);
  return JSON.stringify({
    title: clean(input.title),
    description: clean(input.description ?? ""),
    category: input.postType,
  });
}
