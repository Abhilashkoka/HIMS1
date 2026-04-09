export function TallManText({ text, className = "" }: { text: string; className?: string }) {
  if (!text) return null;
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <span className={className}>
      {parts.map((part, i) => {
        if (part.startsWith("**") && part.endsWith("**")) {
          const inner = part.slice(2, -2);
          return (
            <span key={i} className="font-bold text-red-700 uppercase">
              {inner}
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </span>
  );
}

export function renderTallMan(text: string): string {
  if (!text) return "";
  return text.replace(/\*\*([^*]+)\*\*/g, "$1");
}
