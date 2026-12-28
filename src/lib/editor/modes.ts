// Small highlighters for the formats no package covers.
import type { StreamParser } from "@codemirror/language";

/** `.env`, `.ini`, `.properties`, `.editorconfig` and the like. */
export const properties: StreamParser<{ value: boolean }> = {
  name: "properties",
  startState: () => ({ value: false }),
  token(stream, state) {
    if (stream.sol()) state.value = false;
    if (stream.eatSpace()) return null;
    if (!state.value) {
      if (/[#;]/.test(stream.peek()!)) {
        stream.skipToEnd();
        return "comment";
      }
      if (stream.match(/^\[[^\]]*\]?/)) return "heading";
      if (stream.match(/^export(?=\s)/)) return "keyword";
      if (stream.eat(/[=:]/)) {
        state.value = true;
        return "operator";
      }
      stream.match(/^[^=:\s]+/) || stream.next();
      return "propertyName";
    }
    if (stream.match(/^\$\{[^}]*\}?/)) return "variableName.special";
    if (stream.match(/^"(?:\\.|[^"\\])*"?/) || stream.match(/^'[^']*'?/)) return "string";
    if (stream.peek() === "#" && /\s/.test(stream.string[stream.pos - 1] ?? "")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match(/^(true|false|null|yes|no|on|off)(?![^\s])/i)) return "atom";
    if (stream.match(/^-?\d+(\.\d+)?(?![^\s])/)) return "number";
    stream.next();
    stream.eatWhile(/[^\s"'$]/);
    return "string";
  },
  languageData: { commentTokens: { line: "#" } },
};

/** `.gitignore` and its relatives. */
export const ignore: StreamParser<unknown> = {
  name: "ignore",
  token(stream) {
    if (stream.sol() && stream.peek() === "#") {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.sol() && stream.eat("!")) return "keyword";
    if (stream.eat(/[*?]/) || stream.match(/^\[[^\]]*\]/)) return "atom";
    if (stream.eat(/[/\\]/)) return "operator";
    stream.next();
    stream.eatWhile(/[^*?[/\\]/);
    return "string";
  },
  languageData: { commentTokens: { line: "#" } },
};
