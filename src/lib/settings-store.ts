import { create } from "zustand";

export type Section = "ai" | "repo" | "batch" | "about";
/** 설정 창에 열린 항목. 닫혔으면 null. 머리글의 버튼과, 분석이 막힌 자리의 버튼이 함께 쓴다. */
type SettingsState = { section: Section | null; open: (section: Section) => void; close: () => void };

export const useSettingsStore = create<SettingsState>()((set) => ({
  section: null,
  open: (section) => set({ section }),
  close: () => set({ section: null }),
}));
