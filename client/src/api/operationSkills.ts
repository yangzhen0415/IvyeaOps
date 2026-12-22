import { api } from "./client";

export type OperationSkill = {
  name: string;
  title: string;
  description: string;
  category: string;
  personal: boolean;
};

export async function listOperationSkills(): Promise<OperationSkill[]> {
  const { data } = await api.get<OperationSkill[]>("/skill/operations");
  return data;
}

export type ConsoleExtension = {
  id: string;
  title: string;
  description: string;
  configured: boolean;
  locked?: boolean;
  kind: "mcp" | "web";
};

export async function listExtensions(): Promise<ConsoleExtension[]> {
  const { data } = await api.get<ConsoleExtension[]>("/personal-ops/extensions");
  return data;
}
