import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { toDashView, type DashView, type SchemaId } from "../utils/schema";
import Icon from "../components/Icon";
import ScoreBadge from "../components/ScoreBadge";
import DashThumb from "../components/DashThumb";

type FilterId = SchemaId | "all";
type SortId = "recent" | "score";

const SCHEMA_FILTERS: { id: FilterId; label: string; icon: string }[] = [
  { id: "all",         label: "Todos",      icon: "squares-four"     },
  { id: "vendas",      label: "Vendas",     icon: "trend-up"         },
  { id: "estoque",     label: "Estoque",    icon: "package"          },
  { id: "financeiro",  label: "Financeiro", icon: "currency-dollar"  },
  { id: "compras",     label: "Compras",    icon: "truck"            },
  { id: "rh",          label: "RH",         icon: "users-three"      },
  { id: "geral",       label: "Geral",      icon: "circles-three"    },
];

const SORT_OPTS: { id: SortId; label: string; icon: string }[] = [
  { id: "recent", label: "Mais recentes", icon: "clock" },
  { id: "score",  label: "Melhor score",  icon: "star"  },
];

export default function HistoryPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<FilterId>("all");
  const [sort, setSort] = useState<SortId>("recent");
  const [favs, setFavs] = useState<Set<string>>(new Set());

  const { data, isLoading, error } = useQuery({
    queryKey: ["dashboards"],
    queryFn: api.list,
  });

  const views: DashView[] = useMemo(
    () => (data ?? []).map(toDashView),
    [data],
  );

  const filtered = useMemo(() => {
    let arr = [...views];
    if (filter !== "all") arr = arr.filter((d) => d.schema === filter);
    if (q.trim()) {
      const needle = q.toLowerCase();
      arr = arr.filter((d) =>
        (d.human + " " + d.slug + " " + d.desc).toLowerCase().includes(needle),
      );
    }
    if (sort === "score") arr.sort((a, b) => b.score - a.score);
    else arr.sort((a, b) => +new Date(b.created) - +new Date(a.created));
    return arr;
  }, [views, q, filter, sort]);

  const counts: Record<string, number> = useMemo(() => {
    const c: Record<string, number> = { all: views.length };
    for (const d of views) c[d.schema] = (c[d.schema] || 0) + 1;
    return c;
  }, [views]);

  if (isLoading) {
    return (
      <main className="page">
        <div className="empty-state">
          <div className="empty-state-icon">
            <Icon name="spinner-gap" weight="bold" />
          </div>
          <h3>Carregando…</h3>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="page">
        <div className="empty-state">
          <div className="empty-state-icon">
            <Icon name="warning-octagon" weight="fill" />
          </div>
          <h3>Erro ao carregar</h3>
          <p>{(error as Error).message}</p>
        </div>
      </main>
    );
  }

  function toggleFav(slug: string) {
    setFavs((s) => {
      const next = new Set(s);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  return (
    <main className="page" data-screen-label="02 Histórico">
      <div className="fade-in">
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: 24,
            marginBottom: 28,
          }}
        >
          <div>
            <div className="page-eyebrow">Histórico</div>
            <h1 className="page-title" style={{ fontSize: 38, marginBottom: 8 }}>
              Seus <em>dashboards</em>
            </h1>
            <p className="page-lead" style={{ fontSize: 15, marginBottom: 0 }}>
              {views.length} dashboards gerados.
            </p>
          </div>
          <button className="btn btn-primary btn-lg" onClick={() => navigate("/")}>
            <Icon name="plus" weight="bold" />
            Novo dashboard
          </button>
        </div>

        <div className="history-toolbar">
          <div className="search-input">
            <Icon name="magnifying-glass" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Buscar por nome, descrição…"
            />
            <span className="kbd">⌘ K</span>
          </div>
          <div className="filter-pills">
            {SCHEMA_FILTERS.map((f) => {
              if (f.id !== "all" && !counts[f.id]) return null;
              return (
                <button
                  key={f.id}
                  className={`filter-pill ${filter === f.id ? "active" : ""}`}
                  onClick={() => setFilter(f.id)}
                >
                  <Icon name={f.icon} weight={filter === f.id ? "fill" : "regular"} />
                  {f.label}
                  <span className="count">{counts[f.id] || 0}</span>
                </button>
              );
            })}
          </div>
          <div style={{ flex: 1 }} />
          <SortDropdown sort={sort} setSort={setSort} />
        </div>

        {filtered.length === 0 ? (
          q.trim() ? (
            <div className="empty-state">
              <div className="empty-state-icon">
                <Icon name="magnifying-glass" weight="bold" />
              </div>
              <h3>Não achei nada com "{q}"</h3>
              <p>Tenta ajustar a busca ou limpar os filtros.</p>
              <button
                className="btn btn-secondary"
                onClick={() => {
                  setQ("");
                  setFilter("all");
                }}
              >
                <Icon name="arrow-counter-clockwise" /> Limpar filtros
              </button>
            </div>
          ) : (
            <EmptyHistory onCreate={() => navigate("/")} />
          )
        ) : (
          <div className="history-grid">
            {filtered.map((d, i) => (
              <DashCard
                key={d.slug}
                dash={d}
                index={i}
                favored={favs.has(d.slug)}
                onToggleFav={() => toggleFav(d.slug)}
                onOpen={() => navigate(`/dashboards/${encodeURIComponent(d.slug)}`)}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

interface CardProps {
  dash: DashView;
  index: number;
  favored: boolean;
  onToggleFav: () => void;
  onOpen: () => void;
}

function DashCard({ dash, index, favored, onToggleFav, onOpen }: CardProps) {
  function stop(e: React.MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
  }
  const schemaMeta = SCHEMA_FILTERS.find((s) => s.id === dash.schema) ?? SCHEMA_FILTERS[0];
  return (
    <a
      className="dash-card rise-in"
      style={{ animationDelay: `${index * 40}ms` }}
      onClick={onOpen}
      href={`/dashboards/${dash.slug}`}
    >
      <div className="dash-card-thumb">
        <DashThumb variant={dash.schema} />
        <div className="thumb-overlay">
          <button
            className="hover-action"
            title={favored ? "Desfavoritar" : "Favoritar"}
            onClick={(e) => {
              stop(e);
              onToggleFav();
            }}
          >
            <Icon
              name="star"
              weight={favored ? "fill" : "regular"}
              style={{ color: favored ? "var(--prisma-sun)" : "inherit" }}
            />
          </button>
          <button className="hover-action" title="Duplicar" onClick={stop}>
            <Icon name="copy" />
          </button>
          <button className="hover-action danger" title="Apagar" onClick={stop}>
            <Icon name="trash" />
          </button>
        </div>
      </div>
      <div className="dash-card-body">
        <div className="dash-card-top">
          <div className="dash-card-title">
            <span className="human">{dash.human}</span>
            <span className="slug">{dash.slug}</span>
          </div>
          <ScoreBadge score={dash.score} />
        </div>
        <div className="dash-card-desc">{dash.desc}</div>
        <div className="dash-card-footer">
          <span className={`tag schema-${dash.schema}`}>
            <Icon name={schemaMeta.icon} weight="bold" />
            {schemaMeta.label}
          </span>
          <span className="dash-card-meta">
            <Icon name="clock" /> {dash.ago}
          </span>
        </div>
      </div>
    </a>
  );
}

interface SortDropdownProps {
  sort: SortId;
  setSort: (v: SortId) => void;
}

function SortDropdown({ sort, setSort }: SortDropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function h(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    window.addEventListener("mousedown", h);
    return () => window.removeEventListener("mousedown", h);
  }, [open]);

  const cur = SORT_OPTS.find((s) => s.id === sort)!;
  return (
    <div style={{ position: "relative" }} ref={ref}>
      <button className="filter-pill" onClick={() => setOpen(!open)}>
        <Icon name={cur.icon} />
        {cur.label}
        <Icon name="caret-down" style={{ fontSize: 12, opacity: 0.6 }} />
      </button>
      {open && (
        <div
          className="card scale-in"
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            right: 0,
            minWidth: 200,
            padding: 4,
            boxShadow: "var(--shadow-lg)",
            zIndex: 30,
          }}
        >
          {SORT_OPTS.map((o) => {
            const active = sort === o.id;
            return (
              <button
                key={o.id}
                onClick={() => {
                  setSort(o.id);
                  setOpen(false);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  width: "100%",
                  padding: "8px 10px",
                  border: "none",
                  background: active
                    ? "color-mix(in oklab, var(--primary) 10%, transparent)"
                    : "transparent",
                  borderRadius: 7,
                  cursor: "pointer",
                  textAlign: "left",
                  color: "var(--text-main)",
                  font: "inherit",
                  fontSize: 13,
                }}
              >
                <Icon
                  name={o.icon}
                  weight={active ? "fill" : "regular"}
                  style={{ color: active ? "var(--primary)" : "var(--text-sec)", fontSize: 15 }}
                />
                <span style={{ flex: 1, fontWeight: active ? 600 : 500 }}>{o.label}</span>
                {active && <Icon name="check" weight="bold" style={{ color: "var(--primary)" }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function EmptyHistory({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="empty-state">
      <div className="empty-state-icon">
        <Icon name="sparkle" weight="fill" />
      </div>
      <h3>Ainda sem dashboards por aqui</h3>
      <p>
        Descreva o que quer ver e a Lumen monta. Em ~30 segundos você tem um dashboard interativo nas mãos.
      </p>
      <button className="btn btn-primary btn-lg" onClick={onCreate}>
        <Icon name="sparkle" weight="fill" /> Criar o primeiro
      </button>
    </div>
  );
}
