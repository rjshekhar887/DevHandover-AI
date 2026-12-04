import React from 'react';
import { AlertTriangle, ShieldAlert, Info } from 'lucide-react';

interface MarkdownRendererProps {
  markdown: string;
}

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|_[^_]+_)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[0.82em] text-indigo-300 border border-slate-700/70"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('_') && token.endsWith('_')) {
      parts.push(
        <em key={key++} className="italic text-slate-400">
          {token.slice(1, -1)}
        </em>
      );
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
}

function getRiskCalloutStyle(line: string): {
  level: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  classes: string;
  icon: React.ReactNode;
} | null {
  if (/\[CRITICAL\]/i.test(line)) {
    return {
      level: 'CRITICAL',
      classes: 'border-rose-500/40 bg-rose-500/10 text-rose-100',
      icon: <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />,
    };
  }
  if (/\[HIGH\]/i.test(line)) {
    return {
      level: 'HIGH',
      classes: 'border-amber-500/40 bg-amber-500/10 text-amber-100',
      icon: <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />,
    };
  }
  if (/\[MEDIUM\]/i.test(line)) {
    return {
      level: 'MEDIUM',
      classes: 'border-sky-500/30 bg-sky-500/10 text-sky-100',
      icon: <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />,
    };
  }
  if (/\[LOW\]/i.test(line)) {
    return {
      level: 'LOW',
      classes: 'border-slate-700 bg-slate-800/60 text-slate-200',
      icon: <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />,
    };
  }
  return null;
}

export function MarkdownRenderer({ markdown }: MarkdownRendererProps) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code blocks
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      elements.push(
        <div
          key={`code-${i}`}
          className="my-4 overflow-hidden rounded-lg border border-slate-800 bg-slate-950"
        >
          {lang && (
            <div className="border-b border-slate-800 bg-slate-900/80 px-3 py-1 font-mono text-[11px] uppercase tracking-wider text-slate-400">
              {lang}
            </div>
          )}
          <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-slate-200">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>
      );
      continue;
    }

    // Blank line
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Headings
    if (line.startsWith('# ')) {
      elements.push(
        <h1
          key={`h1-${i}`}
          className="mb-3 mt-1 border-b border-slate-800 pb-3 text-xl font-bold tracking-tight text-slate-50"
        >
          {renderInline(line.slice(2))}
        </h1>
      );
      i++;
      continue;
    }

    if (line.startsWith('## ')) {
      elements.push(
        <h2
          key={`h2-${i}`}
          className="mb-3 mt-6 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-indigo-300"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
          {renderInline(line.slice(3))}
        </h2>
      );
      i++;
      continue;
    }

    if (line.startsWith('### ')) {
      elements.push(
        <h3
          key={`h3-${i}`}
          className="mb-2 mt-5 text-sm font-semibold text-slate-100"
        >
          {renderInline(line.slice(4))}
        </h3>
      );
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      elements.push(
        <blockquote
          key={`bq-${i}`}
          className="my-3 rounded-r-lg border-l-2 border-indigo-400 bg-indigo-500/5 px-4 py-2.5 text-sm text-slate-300"
        >
          {renderInline(line.slice(2))}
        </blockquote>
      );
      i++;
      continue;
    }

    // Bullet lists (with risk callouts for severity-tagged items)
    if (line.startsWith('- ') || line.startsWith('* ')) {
      const items: string[] = [];
      while (i < lines.length && (lines[i].startsWith('- ') || lines[i].startsWith('* '))) {
        items.push(lines[i].slice(2));
        i++;
      }
      elements.push(
        <ul key={`ul-${i}`} className="my-3 space-y-2">
          {items.map((item, idx) => {
            const callout = getRiskCalloutStyle(item);
            if (callout) {
              return (
                <li
                  key={idx}
                  className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed ${callout.classes}`}
                >
                  {callout.icon}
                  <span className="flex-1">{renderInline(item)}</span>
                </li>
              );
            }
            return (
              <li
                key={idx}
                className="flex items-start gap-2.5 text-sm leading-relaxed text-slate-300"
              >
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-500" />
                <span>{renderInline(item)}</span>
              </li>
            );
          })}
        </ul>
      );
      continue;
    }

    // Paragraph
    elements.push(
      <p key={`p-${i}`} className="my-2.5 text-sm leading-relaxed text-slate-300">
        {renderInline(line)}
      </p>
    );
    i++;
  }

  return <div className="space-y-0.5">{elements}</div>;
}
