import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Decision } from "./session";

export interface ConversationSummary {
  id: string;
  title: string;
  folder: string;
  project: string;
  running: boolean;
  pending: number;
  approvals: number;
  /** Conversación sin carpeta (para hablar, no para trabajar en un proyecto). */
  general?: boolean;
  /** Respuestas guardadas que Alfred aún no recibió. */
  ready?: number;
  decisions: Decision[];
  last?: string | null;
  updated: number;
}

/** Todas las conversaciones (para el inicio y su contador); se vuelven a pedir cuando `version` cambia. */
export function useConversations(version: number) {
  const [list, setList] = useState<ConversationSummary[]>([]);
  const refresh = useCallback(() => {
    invoke<ConversationSummary[]>("conversations_list").then(setList).catch(() => undefined);
  }, []);
  useEffect(refresh, [version, refresh]);
  const needsYou = list.reduce((n, c) => n + c.pending + c.approvals, 0);
  return { list, refresh, needsYou };
}
