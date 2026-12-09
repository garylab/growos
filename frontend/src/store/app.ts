import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface CurrentUser { id: string; email: string; name: string | null; role: string; must_change_password: boolean }
export type PanelKey = "sidebar" | "chat" | "drawer";

interface AppState {
  token: string | null;
  user: CurrentUser | null;
  accountId: string | null;
  selectAccount: (id: string, role: string) => void;
  brandId: string | null;
  theme: "light" | "dark";
  chatOpen: boolean;
  panelWidths: Partial<Record<PanelKey, number>>;
  setPanelWidth: (panel: PanelKey, width: number) => void;
  activeChats: Record<string, string | null>;
  setActiveChat: (scope: string, id: string | null) => void;
  setChatOpen: (open: boolean) => void;
  setTheme: (t: "light" | "dark") => void;
  setToken: (t: string | null) => void;
  setUser: (u: CurrentUser | null) => void;
  setBrandId: (id: string | null) => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      accountId: null,
      selectAccount: (accountId, role) => set(s => ({ accountId, brandId: null, user: s.user && { ...s.user, role } })),
      brandId: null,
      theme: typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
      chatOpen: false,
      panelWidths: {},
      setPanelWidth: (panel, width) => set(s => ({ panelWidths: { ...s.panelWidths, [panel]: width } })),
      activeChats: {},
      setActiveChat: (scope, id) => set(s => ({ activeChats: { ...s.activeChats, [scope]: id } })),
      setChatOpen: (chatOpen) => set({ chatOpen }),
      setTheme: (theme) => set({ theme }),
      setToken: (token) => set({ token, accountId: null, brandId: null, user: null }),
      setUser: (user) => set({ user }),
      setBrandId: (brandId) => set({ brandId }),
    }),
    { name: "growos-app" },
  ),
);
