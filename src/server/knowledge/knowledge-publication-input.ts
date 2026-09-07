import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  MAX_KNOWLEDGE_PACKET_BYTES,
  knowledgePublicationSchema,
} from "../../lib/knowledge/knowledge-publication.ts";

export const PUBLICATION_USAGE =
  "pnpm knowledge:publish --file <packet.json> [--dry-run | --publish --backup-confirmed]";
export type PublicationArguments = {
  file: string;
  mode: "dry-run" | "publish";
  backupConfirmed: boolean;
};

export function parsePublicationArguments(args: string[]): PublicationArguments {
  let file: string | undefined;
  let mode: "dry-run" | "publish" = "dry-run";
  let modeSet = false;
  let backupConfirmed = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--file" && !file && args[i + 1] && !args[i + 1]!.startsWith("--"))
      file = args[++i];
    else if ((arg === "--dry-run" || arg === "--publish") && !modeSet) {
      mode = arg === "--publish" ? "publish" : "dry-run";
      modeSet = true;
    } else if (arg === "--backup-confirmed" && !backupConfirmed) backupConfirmed = true;
    else throw new Error(`Invalid or duplicate argument. Usage: ${PUBLICATION_USAGE}`);
  }
  if (
    !file ||
    (mode === "publish" && !backupConfirmed) ||
    (mode === "dry-run" && backupConfirmed)
  ) {
    throw new Error(
      `Publication requires a verified backup acknowledgement. Usage: ${PUBLICATION_USAGE}`,
    );
  }
  return { file, mode, backupConfirmed };
}

export async function readKnowledgePublication(file: string) {
  // Nonblocking open prevents a FIFO from hanging a maintenance job. Validate
  // and bound the opened descriptor, not a separate stat-then-read path.
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_KNOWLEDGE_PACKET_BYTES)
      throw new Error("Packet must be a regular JSON file no larger than 1 MiB.");
    const buffer = Buffer.alloc(MAX_KNOWLEDGE_PACKET_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const read = await handle.read(buffer, size, buffer.length - size, null);
      if (!read.bytesRead) break;
      size += read.bytesRead;
    }
    if (size > MAX_KNOWLEDGE_PACKET_BYTES) throw new Error("Packet exceeds 1 MiB.");
    return knowledgePublicationSchema.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)),
      ),
    );
  } finally {
    await handle.close();
  }
}
