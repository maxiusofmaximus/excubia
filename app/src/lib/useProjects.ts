import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type TaskState = "pendiente" | "en curso" | "para revisar" | "hecho";
export interface Task { titulo: string; estado: TaskState; conversationId?: string }
export interface ForYou { id: string; pregunta: string; conversationId: string }
/** Una decisión que tomaste en la carpeta; Alfred la recibe en cada turno. */
export interface Decided { pregunta: string; respuesta: string; fecha: string; conversationId?: string }
export interface Project {
  folder: string;
  project: string;
  goal: string;
  /** Modo plan: Alfred lee y pregunta, y no cambia nada hasta que apruebes el plan. */
  plan?: boolean;
  tasks: Task[];
  progress: number;
  forYou: ForYou[];
  decided: Decided[];
  running: boolean;
  conversations: { id: string; title: string; running: boolean; pending: number }[];
}

const sameFolder = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

/** Los proyectos (objetivo, tablero, avance); se vuelven a pedir cuando `version` cambia. */
export function useProjects(version: number) {
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    invoke<Project[]>("projects_list").then(setProjects).catch(() => undefined);
  }, [version]);
  const of = (folder?: string) => (folder ? projects.find((p) => sameFolder(p.folder, folder)) : undefined);
  return { projects, of };
}
