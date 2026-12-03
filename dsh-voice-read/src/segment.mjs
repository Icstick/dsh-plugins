// 句子切分与「朗读前清洗」——纯函数，零依赖，可单测。
//
// 为什么单独一层：朗读质量的瓶颈不在 TTS，在喂给它的文本。
// 助手回复里混着代码块、表格、链接、markdown 标记，直接读出来是噪音。

const FENCE = /```[\s\S]*?```/g;

/** 去掉不该读出来的东西：代码块、行内代码标记、链接地址、表格线、多余空白。 */
export function cleanForSpeech(input) {
  if (!input) return '';
  let s = String(input);
  s = s.replace(FENCE, (m) => (/^\s*```[a-zA-Z]*\s*$/.test(m) ? '' : '')); // 整块代码不读
  s = s.replace(/`([^`]+)`/g, '$1');           // 行内代码保留文字、去掉反引号
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');   // 图片整个丢掉
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'); // 链接只留文字
  s = s.replace(/https?:\/\/\S+/g, '');         // 裸 URL 不读
  s = s.replace(/^\s*\|.*\|\s*$/gm, '');        // markdown 表格行不读
  s = s.replace(/^\s*#{1,6}\s*/gm, '');          // 标题井号
  s = s.replace(/^\s*[-*+]\s+/gm, '');           // 列表符号
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1');     // 粗体
  s = s.replace(/[*_~]{1,2}/g, '');                // 残留强调符
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

const ENDERS = new Set(['。', '！', '？', '!', '?', '；', ';', '…', '\n']);

/**
 * 切成可逐句朗读的片段。
 * 规则：句末标点/换行断句；过短（< minLen）与下一句合并；过长（> maxLen）在逗号处再切。
 */
export function splitSentences(input, { minLen = 8, maxLen = 80 } = {}) {
  const text = cleanForSpeech(input);
  if (!text) return [];
  const raw = [];
  let buf = '';
  for (const ch of text) {
    buf += ch;
    if (ENDERS.has(ch)) { raw.push(buf); buf = ''; }
  }
  if (buf.trim()) raw.push(buf);

  const merged = [];
  for (const piece of raw) {
    const p = piece.trim();
    if (!p) continue;
    if (merged.length && (merged[merged.length - 1].length + p.length) < minLen) {
      merged[merged.length - 1] += ' ' + p;
    } else {
      merged.push(p);
    }
  }

  const out = [];
  for (const s of merged) {
    if (s.length <= maxLen) { out.push(s); continue; }
    let rest = s;
    while (rest.length > maxLen) {
      let cut = -1;
      for (let i = maxLen; i >= Math.floor(maxLen * 0.5); i--) {
        if ('，,、：:'.includes(rest[i])) { cut = i + 1; break; }
      }
      if (cut < 0) cut = maxLen;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  }
  return out.filter((s) => s.length > 0);
}
