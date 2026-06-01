import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import Icon from "./Icon";

const DARK_KEY = "lumen.theme";

export default function AppHeader() {
  const location = useLocation();

  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const stored = localStorage.getItem(DARK_KEY);
    if (stored != null) return stored === "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    localStorage.setItem(DARK_KEY, dark ? "dark" : "light");
  }, [dark]);

  const onHistory =
    location.pathname.startsWith("/dashboards");

  return (
    <header className="app-header">
      <nav className="app-nav">
        <NavLink
          to="/"
          end
          className={({ isActive }) => `app-nav-link ${isActive ? "active" : ""}`}
        >
          {({ isActive }) => (
            <>
              <Icon name="sparkle" weight={isActive ? "fill" : "regular"} />
              Gerar
            </>
          )}
        </NavLink>
        <NavLink
          to="/dashboards"
          className={`app-nav-link ${onHistory ? "active" : ""}`}
        >
          <Icon name="squares-four" weight={onHistory ? "fill" : "regular"} />
          Histórico
        </NavLink>
      </nav>

      <div className="app-header-spacer" />

      <div className="app-header-tools">
        <button
          className="hbtn"
          onClick={() => setDark((d) => !d)}
          title={dark ? "Modo claro" : "Modo escuro"}
        >
          <Icon name={dark ? "sun" : "moon"} />
        </button>
        <button className="hbtn notif" title="Notificações">
          <Icon name="bell" />
        </button>
      </div>
    </header>
  );
}
