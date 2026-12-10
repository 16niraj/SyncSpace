import { useEffect, useMemo, useState } from "react";
import CodeMirror, { EditorView } from "@uiw/react-codemirror";

const LANGUAGE_LOADERS = {
  javascript: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ jsx: true });
  },
  typescript: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ jsx: true, typescript: true });
  },
  python: async () => {
    const { python } = await import("@codemirror/lang-python");
    return python();
  },
  java: async () => {
    const { java } = await import("@codemirror/lang-java");
    return java();
  },
  cpp: async () => {
    const { cpp } = await import("@codemirror/lang-cpp");
    return cpp();
  },
  c: async () => {
    const { cpp } = await import("@codemirror/lang-cpp");
    return cpp();
  },
  html: async () => {
    const { html } = await import("@codemirror/lang-html");
    return html();
  },
  css: async () => {
    const { css } = await import("@codemirror/lang-css");
    return css();
  },
  json: async () => {
    const { json } = await import("@codemirror/lang-json");
    return json();
  },
  sql: async () => {
    const { sql } = await import("@codemirror/lang-sql");
    return sql();
  },
  go: async () => {
    const { go } = await import("@codemirror/lang-go");
    return go();
  },
  rust: async () => {
    const { rust } = await import("@codemirror/lang-rust");
    return rust();
  },
  markdown: async () => {
    const { markdown } = await import("@codemirror/lang-markdown");
    return markdown();
  },
};

const languageExtensionCache = new Map();

async function loadLanguageExtension(language) {
  if (!language || language === "plaintext") {
    return null;
  }
  if (languageExtensionCache.has(language)) {
    return languageExtensionCache.get(language);
  }
  const loader = LANGUAGE_LOADERS[language];
  if (!loader) {
    return null;
  }
  const ext = await loader();
  languageExtensionCache.set(language, ext);
  return ext;
}

const SHARED_THEME_RULES = {
  "&": {
    height: "100%",
    fontSize: "14px",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    fontFamily:
      'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    lineHeight: "1.6",
  },
  ".cm-gutters": {
    minWidth: "44px",
  },
  ".cm-cursor": {
    borderLeftColor: "#A875FF",
  },
};

const syncSpaceLightTheme = EditorView.theme({
  ...SHARED_THEME_RULES,
  "&": {
    ...SHARED_THEME_RULES["&"],
    backgroundColor: "#FFFFFF",
    color: "#1F2937",
  },
  ".cm-gutters": {
    ...SHARED_THEME_RULES[".cm-gutters"],
    backgroundColor: "#FAFAFA",
    color: "#9CA3AF",
    borderRight: "1px solid #E5E7EB",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "#F3E8FF",
    color: "#7E22CE",
  },
  ".cm-activeLine": {
    backgroundColor: "#FAF5FF",
  },
  ".cm-selectionBackground, ::selection": {
    backgroundColor: "#E9D5FF",
  },
});

const syncSpaceDarkTheme = EditorView.theme(
  {
    ...SHARED_THEME_RULES,
    "&": {
      ...SHARED_THEME_RULES["&"],
      backgroundColor: "#181825",
      color: "#E5E7EB",
    },
    ".cm-gutters": {
      ...SHARED_THEME_RULES[".cm-gutters"],
      backgroundColor: "#1E1E2E",
      color: "#6B7280",
      borderRight: "1px solid #2D2D3D",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "#2A2442",
      color: "#C084FC",
    },
    ".cm-activeLine": {
      backgroundColor: "#222136",
    },
    ".cm-selectionBackground, ::selection": {
      backgroundColor: "#3B2D5E",
    },
  },
  { dark: true },
);

const BASIC_SETUP = {
  lineNumbers: true,
  highlightActiveLineGutter: true,
  highlightActiveLine: true,
  foldGutter: true,
  bracketMatching: true,
  closeBrackets: true,
  indentOnInput: true,
  autocompletion: false,
  tabSize: 2,
};

/**
 * Lightweight CodeMirror 6 editor with on-demand language chunk loading.
 */
export default function CodeEditor({ value, language, onChange, isDark = false }) {
  const [loadedLang, setLoadedLang] = useState({ id: null, ext: null });

  useEffect(() => {
    let isCancelled = false;

    loadLanguageExtension(language).then((ext) => {
      if (!isCancelled) {
        setLoadedLang({ id: language, ext });
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [language]);

  const extensions = useMemo(() => {
    const editorTheme = isDark ? syncSpaceDarkTheme : syncSpaceLightTheme;
    const langExt = loadedLang.id === language ? loadedLang.ext : null;
    return langExt ? [editorTheme, langExt] : [editorTheme];
  }, [language, loadedLang, isDark]);

  return (
    <div className="w-full h-full overflow-hidden">
      <CodeMirror
        value={value}
        height="100%"
        theme={isDark ? "dark" : "light"}
        extensions={extensions}
        basicSetup={BASIC_SETUP}
        indentWithTab={true}
        placeholder="Paste or write your code snippet here..."
        onChange={onChange}
        className="h-full"
      />
    </div>
  );
}
