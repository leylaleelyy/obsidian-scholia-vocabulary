import { createTranslator, UILang } from "./i18n";
import {
  EBBINGHAUS_STAGES,
  elapsedDays,
  isDue,
  retention,
  VocabularyEntry,
} from "./model";

export function renderMemoryCurveCard(
  container: HTMLElement,
  entries: VocabularyEntry[],
  lang: UILang,
  onStartReview: () => void
): void {
  const t = createTranslator(lang);
  const now = Date.now();
  const dueCount = entries.filter((e) => isDue(e, now)).length;
  const avgRetention =
    entries.length === 0
      ? 0
      : Math.round(
          (entries.reduce((acc, e) => acc + retention(e, now), 0) / entries.length) * 100
        );
  const masteredCount = entries.filter((e) => e.status === "mastered").length;

  const card = container.createDiv({ cls: "sv-curve-card" });

  // Top header row
  const top = card.createDiv({ cls: "sv-curve-top" });
  const titleWrap = top.createDiv({ cls: "sv-curve-titles" });
  titleWrap.createDiv({ cls: "sv-curve-title", text: t("memory.title") });
  titleWrap.createDiv({ cls: "sv-curve-subtitle", text: t("memory.subtitle") });

  const actionWrap = top.createDiv({ cls: "sv-curve-actions" });
  const dueChip = actionWrap.createSpan({
    cls: `sv-pill ${dueCount > 0 ? "sv-pill-accent" : "sv-pill-good"}`,
    text: dueCount > 0 ? t("memory.dueCount", { count: dueCount }) : t("memory.allFresh"),
  });
  dueChip.setAttr("title", t("memory.title"));

  const reviewBtn = actionWrap.createEl("button", {
    cls: "sv-btn sv-btn-primary",
    text:
      dueCount > 0
        ? t("memory.reviewNow", { count: dueCount })
        : t("memory.reviewAll"),
  });
  reviewBtn.addEventListener("click", onStartReview);

  // SVG Chart
  const chartWrap = card.createDiv({ cls: "sv-curve-chart-wrap" });
  chartWrap.appendChild(buildCurveSvg(entries, now, t));

  // Bottom stats + legend
  const footer = card.createDiv({ cls: "sv-curve-footer" });

  const legend = footer.createDiv({ cls: "sv-curve-legend" });
  addLegendItem(legend, "sv-legend-decay", t("memory.legendDecay"));
  addLegendItem(legend, "sv-legend-reinforced", t("memory.legendReinforced"));
  addLegendItem(legend, "sv-legend-threshold", t("memory.threshold"));

  const stats = footer.createDiv({ cls: "sv-curve-stats" });
  addStat(stats, `${avgRetention}%`, t("memory.avgRetention"));
  addStat(stats, `${masteredCount}/${entries.length}`, t("memory.mastered"));
}

function addLegendItem(parent: HTMLElement, swatchCls: string, label: string): void {
  const item = parent.createDiv({ cls: "sv-legend-item" });
  item.createSpan({ cls: `sv-legend-swatch ${swatchCls}` });
  item.createSpan({ text: label });
}

function addStat(parent: HTMLElement, value: string, label: string): void {
  const box = parent.createDiv({ cls: "sv-curve-stat" });
  box.createSpan({ cls: "sv-curve-stat-val", text: value });
  box.createSpan({ cls: "sv-curve-stat-lbl", text: label });
}

function buildCurveSvg(
  entries: VocabularyEntry[],
  now: number,
  t: (k: string) => string
): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const W = 680;
  const H = 178;
  const padL = 36;
  const padR = 16;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxDay = 30;

  const xOf = (day: number) => padL + (Math.min(maxDay, Math.max(0, day)) / maxDay) * plotW;
  const yOf = (ret: number) => padT + (1 - Math.min(1, Math.max(0, ret))) * plotH;

  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "sv-curve-svg");

  // Horizontal grid lines (20%, 50%, 80%, 100%)
  for (const pct of [0.2, 0.5, 0.8, 1.0]) {
    const y = yOf(pct);
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", String(padL));
    line.setAttribute("x2", String(W - padR));
    line.setAttribute("y1", y.toFixed(1));
    line.setAttribute("y2", y.toFixed(1));
    line.setAttribute("class", pct === 0.8 ? "sv-grid-threshold" : "sv-grid-line");
    svg.appendChild(line);

    const lbl = document.createElementNS(ns, "text");
    lbl.setAttribute("x", String(padL - 6));
    lbl.setAttribute("y", (y + 3.5).toFixed(1));
    lbl.setAttribute("text-anchor", "end");
    lbl.setAttribute("class", pct === 0.8 ? "sv-axis-text sv-axis-accent" : "sv-axis-text");
    lbl.textContent = `${Math.round(pct * 100)}%`;
    svg.appendChild(lbl);
  }

  // X-axis day ticks
  for (const d of [0, 1, 3, 7, 15, 30]) {
    const x = xOf(d);
    const lbl = document.createElementNS(ns, "text");
    lbl.setAttribute("x", x.toFixed(1));
    lbl.setAttribute("y", String(H - 6));
    lbl.setAttribute("text-anchor", "middle");
    lbl.setAttribute("class", "sv-axis-text");
    lbl.textContent = d === 0 ? "0d" : `${d}d`;
    svg.appendChild(lbl);
  }

  // Natural decay curve: R(t) = 0.8^(t / 0.8)
  const decayPts: string[] = [];
  for (let i = 0; i <= 90; i++) {
    const day = (i / 90) * maxDay;
    const r = Math.max(0.08, Math.pow(0.8, day / 0.8));
    decayPts.push(`${i === 0 ? "M" : "L"}${xOf(day).toFixed(1)},${yOf(r).toFixed(1)}`);
  }
  const decayPath = document.createElementNS(ns, "path");
  decayPath.setAttribute("d", decayPts.join(" "));
  decayPath.setAttribute("class", "sv-path-decay");
  svg.appendChild(decayPath);

  // Spaced-repetition reinforced sawtooth curve across review milestones
  const reviewDays = [0, ...EBBINGHAUS_STAGES.filter((d) => d < maxDay)];
  const reinforcedPts: string[] = [];
  for (let seg = 0; seg < reviewDays.length; seg++) {
    const start = reviewDays[seg];
    const end = seg + 1 < reviewDays.length ? reviewDays[seg + 1] : maxDay;
    const stability = EBBINGHAUS_STAGES[Math.min(seg, EBBINGHAUS_STAGES.length - 1)] * 1.15;
    const steps = 16;
    for (let k = 0; k <= steps; k++) {
      const day = start + ((end - start) * k) / steps;
      const dt = day - start;
      const r = Math.max(0.76, Math.pow(0.8, dt / stability));
      reinforcedPts.push(
        `${seg === 0 && k === 0 ? "M" : "L"}${xOf(day).toFixed(1)},${yOf(r).toFixed(1)}`
      );
    }
  }
  const reinforcedPath = document.createElementNS(ns, "path");
  reinforcedPath.setAttribute("d", reinforcedPts.join(" "));
  reinforcedPath.setAttribute("class", "sv-path-reinforced");
  svg.appendChild(reinforcedPath);

  // Live word dots plotted by (elapsedDays, currentRetention)
  const plotted = entries.slice(0, 120);
  for (const e of plotted) {
    const d = Math.min(maxDay, elapsedDays(e, now));
    const r = retention(e, now);
    const due = isDue(e, now);
    const dot = document.createElementNS(ns, "circle");
    dot.setAttribute("cx", xOf(d).toFixed(1));
    dot.setAttribute("cy", yOf(r).toFixed(1));
    dot.setAttribute("r", due ? "4" : "3.4");
    dot.setAttribute("class", due ? "sv-dot-due" : "sv-dot-fresh");

    const title = document.createElementNS(ns, "title");
    title.textContent = `${e.definition.word || e.surface} · ${Math.round(r * 100)}% (${
      due ? t("memory.dueChip") : t("memory.allFresh")
    })`;
    dot.appendChild(title);
    svg.appendChild(dot);
  }

  return svg;
}
