import { Button } from "../../components/ds";

export const PAGE_SIZE = 36;

export default function SkillPager({ count, page, onChange }: {
  count: number;
  page: number;
  onChange: (page: number) => void;
}) {
  const total = Math.ceil(count / PAGE_SIZE);
  if (total <= 1) return null;
  return (
    <nav aria-label="技能分页" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
      <Button size="sm" disabled={!page} onClick={() => onChange(page - 1)}>上一页</Button>
      <span className="dsx-num" aria-live="polite">{page + 1} / {total}</span>
      <Button size="sm" disabled={page >= total - 1} onClick={() => onChange(page + 1)}>下一页</Button>
    </nav>
  );
}
