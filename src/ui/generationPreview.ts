const ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

function readString(content: string, start: number) {
  let value = "";
  let index = start + 1;
  for (; index < content.length; index += 1) {
    const character = content[index];
    if (character === '"') return { value, end: index + 1, complete: true };
    if (character === "\\") {
      const escape = content[++index];
      if (escape === undefined) break;
      if (escape === "u") {
        const digits = content.slice(index + 1, index + 5);
        if (!/^[0-9a-f]{4}$/iu.test(digits)) break;
        value += String.fromCharCode(Number.parseInt(digits, 16));
        index += 4;
      } else {
        if (ESCAPES[escape] === undefined) break;
        value += ESCAPES[escape];
      }
    } else {
      value += character;
    }
  }
  return { value, end: index, complete: false };
}

/** A display-only partial JSON reader, never a validation or application path. */
export function generationPreview(content: string) {
  let depth = 0;
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (character === "{" || character === "[") depth += 1;
    if (character === "}" || character === "]") depth -= 1;
    if (character !== '"') continue;
    const token = readString(content, index);
    if (!token.complete) return "";
    index = token.end - 1;
    if (depth !== 1 || token.value !== "proposedText") continue;
    let next = token.end;
    while (/\s/u.test(content[next] ?? "") && next < content.length) next += 1;
    if (content[next++] !== ":") continue;
    while (/\s/u.test(content[next] ?? "") && next < content.length) next += 1;
    if (content[next] !== '"') return "";
    const text = readString(content, next).value;
    return text.length > 4_000
      ? `${text.slice(0, 4_000)}\n… (aperçu limité à 4 000 caractères)`
      : text;
  }
  return "";
}
