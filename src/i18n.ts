export type UILang = "zh" | "en";

const STRINGS: Record<string, [en: string, zh: string]> = {
  "vocab.title": ["Vocabulary", "生词本"],
  "vocab.subtitle": ["Ebbinghaus spaced repetition with contextual backlinks.", "基于艾宾浩斯遗忘曲线的语境生词本"],
  "vocab.wordCount": ["{count} words", "共 {count} 词"],
  "vocab.practice": ["Practice", "开始复习"],
  "vocab.addWord": ["Add word", "添加单词"],
  "vocab.exportMd": ["Export MD", "导出笔记"],
  "vocab.importJson": ["Import JSON", "导入词库"],
  "vocab.exportJson": ["Export JSON", "导出词库"],
  "vocab.search": ["Search words, meanings, or notes…", "搜索单词、释义或来源笔记…"],
  "vocab.filter.all": ["All", "全部"],
  "vocab.filter.due": ["Due", "待复习"],
  "vocab.status.new": ["New", "新词"],
  "vocab.status.familiar": ["Familiar", "熟悉"],
  "vocab.status.mastered": ["Mastered", "已掌握"],
  "vocab.empty": ["No saved words yet. Select any English word in a note and run “Scholia: Save selected word”, or click Add word.", "还没有收藏任何单词。在笔记中选中英文单词右键“收藏到 Scholia 生词本”，或点击右上角“添加单词”。"],
  "vocab.noMatches": ["No matching words.", "没有匹配的单词"],
  "vocab.moreSources": ["+{count} more context", "展开其余 {count} 条语境"],
  "vocab.fewerSources": ["Show less", "收起语境"],
  "vocab.removeConfirm": ["Remove “{word}” from vocabulary?", "确定从生词本移除“{word}”吗？"],

  "memory.title": ["Ebbinghaus Memory Curve", "艾宾浩斯遗忘曲线"],
  "memory.subtitle": ["Natural decay vs. spaced-repetition reinforcement across 30 days", "30 天自然遗忘 vs. 间隔重复强化 · 每个圆点代表词库中的单词"],
  "memory.dueCount": ["{count} due now", "{count} 词待复习"],
  "memory.allFresh": ["All fresh", "记忆稳固"],
  "memory.avgRetention": ["Avg retention", "平均保持率"],
  "memory.mastered": ["Mastered", "已掌握"],
  "memory.legendDecay": ["Without review", "自然遗忘"],
  "memory.legendReinforced": ["Spaced review", "间隔强化"],
  "memory.threshold": ["80% review line", "80% 复习线"],
  "memory.dueChip": ["Due", "待复习"],
  "memory.inHours": ["in {hours}h", "{hours}小时后"],
  "memory.inDays": ["in {days}d", "{days}天后"],
  "memory.reviewNow": ["Review due ({count})", "立即复习 ({count})"],
  "memory.reviewAll": ["Start practice", "开始一轮练习"],

  "practice.mode.mixed": ["Mixed", "混合滚动"],
  "practice.mode.listen": ["Listen", "听选释义"],
  "practice.mode.dictation": ["Dictation", "听写拼写"],
  "practice.mode.flashcard": ["Flashcard", "闪卡自评"],
  "practice.badge.listen": ["Listen & Meaning", "听选释义"],
  "practice.badge.dictation": ["Dictation", "听写"],
  "practice.rollingTag": ["Rolling review", "滚动巩固"],
  "practice.rolledNotice": ["Queued again in 2–3 cards", "2–3 题后再次巩固"],
  "practice.progress": ["{n} / {total}", "第 {n} / {total} 题"],
  "practice.listen": ["Listen", "朗读"],
  "practice.slow": ["Slow", "慢速"],
  "practice.playSentence": ["Sentence", "读例句"],
  "practice.blind": ["Blind", "盲听"],
  "practice.tryAgain": ["Not quite — pick again", "不太对，再选一次"],
  "practice.notSure": ["Not sure", "不确定"],
  "practice.tapToReveal": ["Click or press Space to reveal meaning", "点击卡片或按空格显示释义"],
  "practice.revealMeaning": ["Reveal meaning", "显示释义"],
  "practice.forgot": ["Again", "忘了"],
  "practice.hard": ["Hard", "模糊"],
  "practice.know": ["Good", "记得"],
  "practice.typePlaceholder": ["Type or Apple Pencil Scribble the spelling…", "输入或用 Apple Pencil 随手写拼写…"],
  "practice.check": ["Check", "核对"],
  "practice.skip": ["Show answer", "看答案"],
  "practice.rewrite": ["Write again", "重写一遍"],
  "practice.correct": ["Correct", "正确"],
  "practice.next": ["Next", "下一题"],
  "practice.finish": ["Finish", "完成"],
  "practice.done": ["Round complete", "本轮完成"],
  "practice.score": ["{right} of {total} first-try accurate", "首次答对 {right} / {total} 题"],
  "practice.accuracy": ["Accuracy", "首次正确率"],
  "practice.bestStreak": ["Best streak", "最高连击"],
  "practice.reviewed": ["Cards reviewed", "本轮题数"],
  "practice.missed": ["Words to reinforce", "本轮错词（已标记复习）"],
  "practice.nextRound": ["Next round", "再来一轮"],
  "practice.practiceMissed": ["Practice missed", "只练错词"],
  "practice.close": ["Close", "关闭"],
  "practice.empty": ["Add some words to start practicing.", "请先添加一些单词再开始练习。"],

  "add.title": ["Add to Scholia Vocabulary", "添加到 Scholia 生词本"],
  "add.lookup": ["AI Lookup", "AI 查词"],
  "add.lookingUp": ["Looking up…", "正在查词…"],
  "add.word": ["Word / Phrase", "单词 / 短语"],
  "add.pos": ["Part of speech", "词性"],
  "add.ipa": ["Pronunciation (IPA)", "音标"],
  "add.native": ["Native meaning", "中文释义"],
  "add.english": ["English definition", "英文释义"],
  "add.sentence": ["Context sentence", "语境例句"],
  "add.save": ["Save word", "保存到生词本"],
  "add.cancel": ["Cancel", "取消"],

  "cmd.openVocab": ["Open Vocabulary Notebook", "打开生词本"],
  "cmd.startPractice": ["Start Ebbinghaus Practice", "开始艾宾浩斯滚动复习"],
  "cmd.saveSelection": ["Look up & save selected word", "查词并收藏选中单词"],
  "cmd.addWord": ["Add word manually", "手动添加单词"],
};

export function createTranslator(lang: UILang) {
  return (key: string, vars?: Record<string, string | number>): string => {
    const pair = STRINGS[key];
    let text = pair ? (lang === "zh" ? pair[1] : pair[0]) : key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
      }
    }
    return text;
  };
}
