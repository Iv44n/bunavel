export function preview(text: string): string {
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}
