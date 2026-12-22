import { defineHexConfig } from "@hex/commands"

// Hex personal transformations — managed by the df nix flake
// (modules/darwin/hex.nix symlinks this file into ~/.config/hex).
//
// Edit here, then `make here` (or copy to ~/.config/hex/hex.config.ts for an
// immediate test). Hex hot-reloads the config ~1/3s after the file changes.
//
// Vocabulary is the fix layer for misheard words (transcription-time, needs
// Labs > Vocabulary biasing ON, currently on). This file only carries
// generic text transformations.

const cleanMessage = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’‘]/g, "")
    .replace(/[.,;:…—–\-()\[\]{}"“”«»]/g, "")
    .replace(/\s+/g, " ")
    .trim()

const splitSentences = (line: string) => {
  const sentences: string[] = []
  const boundary = /[.!?…]+["”’')\]]*(?=\s|$)/g
  let start = 0
  let match: RegExpExecArray | null
  while ((match = boundary.exec(line)) !== null) {
    sentences.push(line.slice(start, match.index + match[0].length))
    start = match.index + match[0].length
  }
  if (start < line.length) sentences.push(line.slice(start))
  return sentences
}

const splitIntoMessages = (text: string) =>
  text
    .split(/\n+/)
    .flatMap(splitSentences)
    .map(cleanMessage)
    .filter((message) => message.length > 0)

export default defineHexConfig({
  transformations: {
    "trim-whitespace": {
      name: "Trim whitespace",
      description: "Remove leading and trailing whitespace",
      transform: (text) => text.trim(),
    },
    "imessage-casual": {
      name: "Casual text in Messages",
      description: "Lowercase in Messages, drop apostrophes and most punctuation, keep ? and !, with blank lines between sentences",
      transform: (text, context) => {
        const app = context.application?.toLowerCase()
        if (app !== "messages" && app !== "imessage" && app !== "com.apple.mobilesms") {
          return text
        }
        return splitIntoMessages(text).join("\n\n")
      },
    },
  },
})
