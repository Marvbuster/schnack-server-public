// Routing-Skeleton: LoginView ⟷ MessengerShell, gesteuert vom Auth-Status (kein Router-Dep).
import { useEffect } from "react";
import { useAuthStore } from "./store/authStore";
import LoginView from "./views/LoginView";
import MessengerShell from "./views/MessengerShell";

export default function App() {
  const status = useAuthStore((s) => s.status);
  const init = useAuthStore((s) => s.init);

  useEffect(() => {
    void init();
  }, [init]);

  if (status === "loading") {
    return (
      <div className="app-loading">
        <span className="brand">Schnack</span>
      </div>
    );
  }
  return status === "loggedIn" ? <MessengerShell /> : <LoginView />;
}
