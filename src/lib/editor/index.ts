// The only way in to the editor from the rest of the application: CodeMirror arrives with the
// first `loadEditor()`, the language packages with the first file of each language.
export { languageOf, LANGUAGE_NAMES, type LanguageId } from "./languages";
export type { EditorLook } from "./theme";
export type { Editor, EditorOptions, EditorSession, EditorStatus, SessionOptions } from "./setup";

export const loadEditor = () => import("./setup");
