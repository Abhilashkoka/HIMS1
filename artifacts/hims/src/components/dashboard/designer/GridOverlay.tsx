interface GridOverlayProps {
  cols?: number;
  rowHeight?: number;
  margin?: [number, number];
  containerWidth?: number;
}

export default function GridOverlay({
  cols = 12,
  rowHeight = 80,
  margin = [16, 16],
  containerWidth = 1200,
}: GridOverlayProps) {
  const [mh, mv] = margin;
  const colWidth = (containerWidth - mh * (cols + 1)) / cols;
  const colsArr = Array.from({ length: cols }, (_, i) => i);
  const rowsArr = Array.from({ length: 12 }, (_, i) => i);

  return (
    <div className="absolute inset-0 pointer-events-none z-0 overflow-hidden opacity-30">
      {colsArr.map(col => (
        <div
          key={col}
          className="absolute top-0 bottom-0 border-r border-blue-200 border-dashed"
          style={{ left: mh + col * (colWidth + mh), width: colWidth }}
        />
      ))}
      {rowsArr.map(row => (
        <div
          key={row}
          className="absolute left-0 right-0 border-b border-blue-200 border-dashed"
          style={{ top: mv + row * (rowHeight + mv), height: rowHeight }}
        />
      ))}
    </div>
  );
}
