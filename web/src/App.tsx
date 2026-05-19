import { Outlet } from "react-router-dom";
import AppHeader from "./components/AppHeader";
import Atmosphere from "./components/Atmosphere";

export default function App() {
  return (
    <>
      <Atmosphere />
      <div className="app-shell">
        <AppHeader />
        <Outlet />
      </div>
    </>
  );
}
