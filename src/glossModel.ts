import { Definition } from "./model";

export type GlossAction =
  | "ask"
  | "explain"
  | "explain_image"
  | "define"
  | "simplify"
  | "illustrate"
  | "check"
  | "connect"
  | "counter";

export type GlossLength = "short" | "normal" | "long";
export type GlossLanguage = "auto" | "zh-CN" | "en";
export type MarkerColor = "yellow" | "green" | "blue" | "pink";

export const MARKER_COLORS: MarkerColor[] = ["yellow", "green", "blue", "pink"];

export interface WebSource {
  n: number;
  title: string;
  site: string;
  url: string;
  date?: string;
}

export interface GlossImage {
  dataUrl: string;
  prompt: string;
}

export interface GlossTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  loading?: boolean;
  searching?: string;
  generatingImage?: string;
  error?: string;
  truncated?: boolean;
  model?: string;
  tokens?: {
    prompt: number;
    completion: number;
    cached?: number;
  };
  webSources?: WebSource[];
  images?: GlossImage[];
}

export interface SentenceGrammarItem {
  part: string;
  explanation: string;
}

export interface SentenceAnalysis {
  simplified: string;
  translation: string;
  chunks: string[];
  backbone: string;
  grammar: SentenceGrammarItem[];
  vocabulary: Definition[];
}

export interface GlossRecord {
  id: string;
  articlePath: string;
  action: GlossAction;
  quote?: string;
  imageDataUrl?: string;
  fromPara?: number;
  toPara?: number;
  atPara?: number;
  question?: string;
  turns: GlossTurn[];
  collapsed: boolean;
  definition?: Definition;
  analysis?: SentenceAnalysis;
  createdAt: number;
  updatedAt: number;
}

export interface NoteAnnotation {
  id: string;
  articlePath: string;
  quote: string;
  para?: number;
  line?: number;
  color: MarkerColor;
  note?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ArticleBrief {
  articlePath: string;
  updatedAt: number;
  gist: string;
  claims: { text: string; cite: number }[];
  caveats: { text: string; cite: number }[];
  sections: { title: string; start: number }[];
}

export interface DocParagraph {
  n: number;
  /** 1-based line number in the markdown file */
  line: number;
  text: string;
}

export function newId(prefix = "g"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Splits a Markdown note into numbered paragraphs [¶1], [¶2], ...
 * skipping YAML frontmatter, while keeping 1-based line numbers for jumping back.
 */
export function parseNoteParagraphs(raw: string): DocParagraph[] {
  const lines = raw.split(/\r?\n/);
  let startIdx = 0;

  // Skip leading YAML frontmatter
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "---" || lines[i].trim() === "...") {
        startIdx = i + 1;
        break;
      }
    }
  }

  const paras: DocParagraph[] = [];
  let buf: string[] = [];
  let blockStartLine = startIdx + 1;
  let inFence = false;

  const flush = () => {
    const text = buf.join("\n").trim();
    if (text) {
      paras.push({ n: paras.length + 1, line: blockStartLine, text });
    }
    buf = [];
  };

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      if (buf.length === 0) blockStartLine = i + 1;
      buf.push(line);
      continue;
    }
    if (!inFence && trimmed === "") {
      flush();
      continue;
    }
    if (buf.length === 0) blockStartLine = i + 1;
    buf.push(line);
  }
  flush();

  return paras;
}

/** Finds the 1-based paragraph number [¶n] containing a 1-based line or matching a quote. */
export function findParaForLocation(
  paras: DocParagraph[],
  line?: number,
  quote?: string
): number | undefined {
  if (paras.length === 0) return undefined;

  let lineMatchedIdx = -1;
  if (typeof line === "number" && line > 0) {
    lineMatchedIdx = 0;
    for (let i = 0; i < paras.length; i++) {
      if (paras[i].line <= line) lineMatchedIdx = i;
      else break;
    }
  }

  if (quote) {
    const stripMd = (s: string) =>
      s
        .replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[*_`~=#>]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
    const cleanQ = stripMd(quote);
    const needles = [cleanQ.slice(0, 80), cleanQ.slice(0, 28), cleanQ].filter((n) => n.length >= 2);

    // If line is provided, check the line-matched paragraph and immediate neighbors first
    if (lineMatchedIdx >= 0) {
      const lo = Math.max(0, lineMatchedIdx - 2);
      const hi = Math.min(paras.length - 1, lineMatchedIdx + 2);
      for (const needle of needles) {
        for (let i = lo; i <= hi; i++) {
          if (stripMd(paras[i].text).includes(needle)) {
            return paras[i].n;
          }
        }
      }
    }

    for (const needle of needles) {
      if (needle.length < 4 && lineMatchedIdx >= 0) continue;
      for (const p of paras) {
        if (stripMd(p.text).includes(needle)) {
          return p.n;
        }
      }
    }
  }

  return lineMatchedIdx >= 0 ? paras[lineMatchedIdx].n : undefined;
}

/** Builds Obsidian-friendly Markdown export for a note's brief, highlights, notes, and glosses. */
export function exportGlossNotesMarkdown(
  title: string,
  articlePath: string,
  glosses: GlossRecord[],
  annotations: NoteAnnotation[],
  brief?: ArticleBrief
): string {
  const out: string[] = [`# ${title} — Scholia Notes`, ``, `Source: [[${articlePath.replace(/\.md$/i, "")}]]`, ``];

  if (brief) {
    out.push(`## Brief`, ``, brief.gist, ``);
    if (brief.claims.length > 0) {
      out.push(`### Key Claims`);
      for (const c of brief.claims) {
        out.push(`- ${c.text}${c.cite > 0 ? ` [¶${c.cite}]` : ""}`);
      }
      out.push(``);
    }
    if (brief.caveats.length > 0) {
      out.push(`### Caveats`);
      for (const c of brief.caveats) {
        out.push(`- ${c.text}${c.cite > 0 ? ` [¶${c.cite}]` : ""}`);
      }
      out.push(``);
    }
  }

  if (annotations.length > 0) {
    out.push(`## Highlights & Notes`, ``);
    for (const a of annotations) {
      const loc = a.para ? `[¶${a.para}] ` : "";
      out.push(`> ${loc}${a.quote}`);
      if (a.note?.trim()) {
        out.push(``, a.note.trim());
      }
      out.push(``);
    }
  }

  if (glosses.length > 0) {
    out.push(`## Glosses`, ``);
    for (const g of glosses) {
      const loc = g.fromPara ? `[¶${g.fromPara}] ` : g.atPara ? `[¶${g.atPara}] ` : "";
      if (g.quote) out.push(`> ${loc}${g.quote}`, ``);
      if (g.question) out.push(`**Q:** ${g.question}`, ``);
      if (g.definition) {
        const d = g.definition;
        out.push(`**${d.word}** ${d.partOfSpeech ? `(${d.partOfSpeech}) ` : ""}${d.pronunciation || ""}`);
        if (d.native) out.push(`- ${d.native}`);
        if (d.english) out.push(`- ${d.english}`);
        out.push(``);
      } else if (g.analysis) {
        const a = g.analysis;
        if (a.simplified) out.push(`- **Simplified:** ${a.simplified}`);
        if (a.translation) out.push(`- **Translation:** ${a.translation}`);
        if (a.backbone) out.push(`- **Backbone:** ${a.backbone}`);
        out.push(``);
      } else {
        for (const t of g.turns) {
          if (t.role === "user") out.push(`**Follow-up:** ${t.text}`, ``);
          else if (t.text) out.push(t.text, ``);
        }
      }
      out.push(`---`, ``);
    }
  }

  return out.join("\n").trim() + "\n";
}
