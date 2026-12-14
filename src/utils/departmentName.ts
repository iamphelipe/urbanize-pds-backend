const lowercaseDepartmentWords = new Set(["de", "da", "do", "das", "dos", "e"]);

function capitalizeDepartmentWord(value: string) {
  if (!value) {
    return value;
  }

  return value.charAt(0).toLocaleUpperCase("pt-BR") + value.slice(1);
}

export function formatDepartmentName(value: string) {
  return value
    .trim()
    .toLocaleLowerCase("pt-BR")
    .split(/\s+/)
    .map((word, index) => {
      if (index > 0 && lowercaseDepartmentWords.has(word)) {
        return word;
      }

      return word
        .split("-")
        .map((part) => capitalizeDepartmentWord(part))
        .join("-");
    })
    .join(" ")
    .replace(/(?<![\p{L}\p{N}_])(?:sdu|seinfra)(?![\p{L}\p{N}_])/giu, (acronym) =>
      acronym.toUpperCase(),
    );
}
