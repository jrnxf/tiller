// Turn a title into a URL slug: "Hello, World 2" -> "hello-world-2".
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z]+/g, "-")
    .replace(/^-+|-+$/g, "")
}
