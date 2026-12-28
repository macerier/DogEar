// Which language a file is, and how each one is loaded. No static import of CodeMirror here.
import type { Extension } from "@codemirror/state";
import type { Language, LanguageDescription, LanguageSupport, StreamParser } from "@codemirror/language";

export type LanguageId =
  | "php" | "js" | "jsx" | "ts" | "tsx" | "html" | "vue" | "svelte" | "css" | "scss" | "sass" | "less"
  | "json" | "jsonc" | "markdown" | "sql" | "yaml" | "rust" | "python" | "shell" | "powershell" | "toml"
  | "xml" | "ini" | "gitignore" | "dockerfile" | "text";

export const LANGUAGE_NAMES: Record<LanguageId, string> = {
  php: "PHP", js: "JavaScript", jsx: "JSX", ts: "TypeScript", tsx: "TSX", html: "HTML", vue: "Vue",
  svelte: "Svelte", css: "CSS", scss: "SCSS", sass: "Sass", less: "Less", json: "JSON",
  jsonc: "JSON with comments", markdown: "Markdown", sql: "SQL", yaml: "YAML", rust: "Rust",
  python: "Python", shell: "Shell", powershell: "PowerShell", toml: "TOML", xml: "XML",
  ini: "Properties", gitignore: "Ignore", dockerfile: "Dockerfile", text: "Plain Text",
};

const EXTENSIONS: Record<string, LanguageId> = {
  php: "php", phtml: "php", php5: "php", inc: "php",
  js: "js", mjs: "js", cjs: "js", jsx: "jsx", ts: "ts", mts: "ts", cts: "ts", tsx: "tsx",
  html: "html", htm: "html", xhtml: "html", vue: "vue", svelte: "svelte",
  css: "css", scss: "scss", sass: "sass", less: "less",
  json: "json", jsonc: "jsonc", json5: "jsonc", "code-workspace": "jsonc", webmanifest: "json", map: "json",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  sql: "sql", yml: "yaml", yaml: "yaml", rs: "rust", py: "python", pyw: "python",
  sh: "shell", bash: "shell", zsh: "shell", ps1: "powershell", psm1: "powershell", psd1: "powershell",
  toml: "toml", xml: "xml", svg: "xml", xsl: "xml", xsd: "xml", plist: "xml", csproj: "xml",
  vbproj: "xml", fsproj: "xml", vcxproj: "xml", props: "xml", targets: "xml", config: "xml",
  manifest: "xml", resx: "xml", xaml: "xml",
  ini: "ini", cfg: "ini", conf: "ini", properties: "ini", env: "ini", editorconfig: "ini",
  dockerfile: "dockerfile",
};

const NAMES: Record<string, LanguageId> = {
  ".bashrc": "shell", ".bash_profile": "shell", ".bash_aliases": "shell", ".profile": "shell",
  ".zshrc": "shell", ".zprofile": "shell",
  ".gitconfig": "ini", ".gitmodules": "ini", ".npmrc": "ini", ".editorconfig": "ini",
  ".gitignore": "gitignore", ".dockerignore": "gitignore", ".npmignore": "gitignore",
  ".gitattributes": "gitignore", ".prettierignore": "gitignore", ".eslintignore": "gitignore",
  ".babelrc": "jsonc", ".eslintrc": "jsonc", ".prettierrc": "json", "composer.lock": "json",
  "cargo.lock": "toml", dockerfile: "dockerfile", containerfile: "dockerfile",
};

/** By the name of the file, then by the `#!` line. */
export function languageOf(path: string, firstLine = ""): LanguageId {
  const parts = path.toLowerCase().split(/[\\/]/);
  const name = parts.pop() ?? "";
  if (Object.hasOwn(NAMES, name)) return NAMES[name];
  if (/^\.env(\.|$)/.test(name)) return "ini";
  if (/^dockerfile\./.test(name)) return "dockerfile";
  if (/^(ts|js)config(\..+)?\.json$/.test(name) || (parts.at(-1) === ".vscode" && name.endsWith(".json")))
    return "jsonc";
  const ext = name.slice(name.lastIndexOf(".") + 1);
  if (name.includes(".") && Object.hasOwn(EXTENSIONS, ext)) return EXTENSIONS[ext];
  const bang = /^#!\s*(\S+)(?:\s+(?:-\S+\s+)*(\S+))?/.exec(firstLine);
  if (bang) {
    let program = bang[1].split("/").pop()!;
    if (program === "env") program = bang[2] ?? "";
    if (/^(ba|z|da|k)?sh$/.test(program)) return "shell";
    if (/^python[\d.]*$/.test(program)) return "python";
    if (/^(node|bun)$/.test(program)) return "js";
    if (/^(deno|tsx|ts-node)$/.test(program)) return "ts";
    if (/^php[\d.]*$/.test(program)) return "php";
    if (program === "pwsh") return "powershell";
  }
  if (/^<\?php/i.test(firstLine)) return "php";
  if (/^<\?xml/.test(firstLine)) return "xml";
  return "text";
}

/** The names of the keyword lists of `complete.ts`. */
export type WordList = "php" | "js" | "ts" | "rust" | "shell" | "powershell" | "dockerfile" | "css";

export interface LoadedLanguage {
  extension: Extension;
  /** Languages that get a keyword list the packages do not ship. */
  words: [Language, WordList][];
}

const cache = new Map<LanguageId, Promise<LoadedLanguage>>();

export function loadLanguage(id: LanguageId): Promise<LoadedLanguage> {
  let loaded = cache.get(id);
  if (!loaded) {
    loaded = load(id);
    cache.set(id, loaded);
    loaded.catch(() => cache.delete(id));
  }
  return loaded;
}

const only = (extension: Extension, words: LoadedLanguage["words"] = []): LoadedLanguage => ({
  extension,
  words,
});

async function stream(parser: () => Promise<StreamParser<unknown>>, list?: WordList) {
  const [{ StreamLanguage }, mode] = await Promise.all([import("@codemirror/language"), parser()]);
  const language = StreamLanguage.define(mode);
  return only(language, list ? [[language, list]] : []);
}

async function javascript(jsx: boolean, typescript: boolean): Promise<LoadedLanguage> {
  const js = await import("@codemirror/lang-javascript");
  const support = js.javascript({ jsx, typescript });
  return only(support, [[support.language, typescript ? "ts" : "js"]]);
}

/** HTML that knows `<style lang="scss">` and `lang="less"`, for Vue and Svelte-like files. */
async function htmlWithStyles(): Promise<LanguageSupport> {
  const [{ html }, { sass }] = await Promise.all([
    import("@codemirror/lang-html"),
    import("@codemirror/lang-sass"),
  ]);
  return html({
    nestedLanguages: [
      { tag: "style", attrs: (a) => a.lang === "scss" || a.lang === "less", parser: sass().language.parser },
      {
        tag: "style",
        attrs: (a) => a.lang === "sass",
        parser: sass({ indented: true }).language.parser,
      },
    ],
  });
}

/** Keyword lists of the languages that HTML holds. */
async function embedded(): Promise<LoadedLanguage["words"]> {
  const js = await import("@codemirror/lang-javascript");
  return [
    [js.javascriptLanguage, "js"],
    [js.typescriptLanguage, "ts"],
  ];
}

async function load(id: LanguageId): Promise<LoadedLanguage> {
  switch (id) {
    case "js":
      return javascript(false, false);
    case "jsx":
      return javascript(true, false);
    case "ts":
      return javascript(false, true);
    case "tsx":
      return javascript(true, true);
    case "php": {
      const { php } = await import("@codemirror/lang-php");
      const support = php();
      return only(support, [[support.language, "php"], ...(await embedded())]);
    }
    case "html":
      return only((await import("@codemirror/lang-html")).html(), await embedded());
    case "vue": {
      const { vue } = await import("@codemirror/lang-vue");
      return only(vue({ base: await htmlWithStyles() }), await embedded());
    }
    case "svelte":
      return only((await import("@replit/codemirror-lang-svelte")).svelte(), await embedded());
    case "css":
      return only((await import("@codemirror/lang-css")).css());
    case "scss":
      return only((await import("@codemirror/lang-sass")).sass());
    case "sass":
      return only((await import("@codemirror/lang-sass")).sass({ indented: true }));
    case "less":
      return stream(async () => (await import("@codemirror/legacy-modes/mode/css")).less, "css");
    case "json":
      return only((await import("@codemirror/lang-json")).json());
    case "jsonc":
      return stream(async () => (await import("@codemirror/legacy-modes/mode/javascript")).json);
    case "markdown": {
      const [{ markdown, markdownLanguage }, codeLanguages] = await Promise.all([
        import("@codemirror/lang-markdown"),
        fenced(),
      ]);
      return only(markdown({ base: markdownLanguage, codeLanguages }));
    }
    case "sql": {
      const { sql, MySQL } = await import("@codemirror/lang-sql");
      return only(sql({ dialect: MySQL, upperCaseKeywords: true }));
    }
    case "yaml":
      return only((await import("@codemirror/lang-yaml")).yaml());
    case "rust": {
      const support = (await import("@codemirror/lang-rust")).rust();
      return only(support, [[support.language, "rust"]]);
    }
    case "python":
      return only((await import("@codemirror/lang-python")).python());
    case "xml":
      return only((await import("@codemirror/lang-xml")).xml());
    case "shell":
      return stream(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell, "shell");
    case "powershell":
      return stream(
        async () => (await import("@codemirror/legacy-modes/mode/powershell")).powerShell,
        "powershell",
      );
    case "toml":
      return stream(async () => (await import("@codemirror/legacy-modes/mode/toml")).toml);
    case "dockerfile":
      return stream(
        async () => (await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile,
        "dockerfile",
      );
    case "ini":
      return stream(async () => (await import("./modes")).properties);
    case "gitignore":
      return stream(async () => (await import("./modes")).ignore);
    case "text":
      return only([]);
  }
}

/** The languages of fenced code in Markdown, each loaded when one first shows up. */
async function fenced(): Promise<LanguageDescription[]> {
  const { LanguageDescription, LanguageSupport, Language } = await import("@codemirror/language");
  const list: [LanguageId, string[]][] = [
    ["php", []], ["js", ["javascript", "node"]], ["jsx", []], ["ts", ["typescript"]], ["tsx", []],
    ["html", []], ["vue", []], ["svelte", []], ["css", []], ["scss", []], ["less", []],
    ["json", []], ["jsonc", ["json5"]], ["sql", ["mysql"]], ["yaml", ["yml"]], ["rust", ["rs"]],
    ["python", ["py"]], ["shell", ["sh", "bash", "zsh", "console"]],
    ["powershell", ["ps1", "pwsh"]], ["toml", []], ["xml", ["svg"]], ["ini", ["env", "properties"]],
    ["dockerfile", ["docker"]],
  ];
  return list.map(([id, alias]) =>
    LanguageDescription.of({
      name: id,
      alias,
      load: async () => {
        const { extension } = await loadLanguage(id);
        if (extension instanceof LanguageSupport) return extension;
        return new LanguageSupport(extension as InstanceType<typeof Language>);
      },
    }),
  );
}
