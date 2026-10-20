import path from "node:path";
import fs from "node:fs";
import PDFDocument from "pdfkit";
import ExcelJS from "exceljs";
import { AppError } from "../errors/AppError";
import type {
  ManagementReport,
  ReportOptions,
  ReportOpenRequest,
} from "../types/managementReports";

export const reportTitles = {
  overview: "Visão Geral de Solicitações",
  departments: "Desempenho das Secretarias",
  categories: "Serviços Mais Solicitados",
  regions: "Solicitações por Região",
  timing: "Tempo de Atendimento",
  executors: "Produtividade dos Executores",
  monthly: "Evolução Mensal",
  backlog: "Pendências e Prioridades",
} as const;
export type ReportKind = keyof typeof reportTitles;
const statuses: Record<string, string> = {
  RECEIVED: "Recebida",
  IN_ANALYSIS: "Em análise",
  FORWARDED_TO_DEPARTMENT: "Encaminhada à secretaria",
  TEAM_ASSIGNED: "Equipe designada",
  ASSIGNED_TO_EXECUTOR: "Executor atribuído",
  IN_PROGRESS: "Em andamento",
  WAITING_DEPARTMENT_VALIDATION: "Aguardando validação",
  COMPLETED: "Concluída",
  RETURNED: "Devolvida",
  CANCELED: "Cancelada",
};
export const reportPriorityLabels: Record<string, string> = {
  LOW: "Baixa",
  NORMAL: "Normal",
  HIGH: "Alta",
  URGENT: "Urgente",
};
type Cell = string | number | Date | null;
interface Section {
  title: string;
  headers: string[];
  rows: Cell[][];
  formats?: Record<number, string>;
  note?: string;
}
const number = (n: number | null) =>
  n === null
    ? "Sem dados"
    : n.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
const date = (value: string | Date) =>
  new Date(value).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
const isoDay = (value: string) => value.split("-").reverse().join("/");

export function reportFilterLabels(
  report: ManagementReport,
  options: ReportOptions,
) {
  const f = report.filters;
  const labels = [
    `Período: ${isoDay(f.startDate)} a ${isoDay(f.endDate)} (America/Sao_Paulo)`,
  ];
  if (f.departmentId)
    labels.push(
      `Secretaria: ${options.departments.find((x) => x.id === f.departmentId)?.name ?? "Indisponível"}`,
    );
  if (f.categoryId)
    labels.push(
      `Categoria: ${options.categories.find((x) => x.id === f.categoryId)?.name ?? "Indisponível"}`,
    );
  if (f.status) labels.push(`Status atual: ${statuses[f.status]}`);
  if (f.priority)
    labels.push(`Prioridade: ${reportPriorityLabels[f.priority]}`);
  if (f.regionId)
    labels.push(
      `Região: ${options.regions.find((x) => x.id === f.regionId)?.name ?? "Indisponível"}`,
    );
  if (f.district) labels.push(`Bairro: ${f.district}`);
  if (labels.length === 1) labels.push("Demais filtros: todos");
  return labels;
}
function openSection(title: string, requests: ReportOpenRequest[]): Section {
  return {
    title,
    headers: [
      "Solicitação",
      "Categoria",
      "Secretaria",
      "Região",
      "Status",
      "Prioridade",
      "Criada em",
      "Dias aberta",
    ],
    rows: requests.map((x) => [
      x.id,
      x.category,
      x.department,
      x.region,
      statuses[x.status],
      reportPriorityLabels[x.priority],
      new Date(x.createdAt),
      x.ageDays,
    ]),
    formats: { 6: "dd/mm/yyyy hh:mm" },
    note: "Até 25 solicitações, entre as criadas no período, em ordem de antiguidade. Dias calculados na emissão.",
  };
}
export function reportSections(
  r: ManagementReport,
  kind: ReportKind,
): Section[] {
  const general: Section = {
    title: "Indicadores",
    headers: ["Indicador", "Período selecionado", "Período anterior"],
    rows: [
      ["Recebidas (criadas)", r.summary.received, r.previous.received],
      [
        "Concluídas da coorte (status atual)",
        r.summary.completed,
        r.previous.completed,
      ],
      ["Em andamento da coorte", r.summary.inProgress, r.previous.inProgress],
      [
        "Pendentes de atendimento da coorte",
        r.summary.pending,
        r.previous.pending,
      ],
      [
        "Aguardando validação da coorte",
        r.summary.awaitingValidation,
        r.previous.awaitingValidation,
      ],
      ["Canceladas da coorte", r.summary.canceled, r.previous.canceled],
      [
        "Resolução da coorte (%)",
        r.summary.resolutionRate,
        r.previous.resolutionRate,
      ],
      [
        "Conclusões aprovadas no intervalo",
        r.summary.completedInPeriod,
        r.previous.completedInPeriod,
      ],
    ],
    note: "Coorte: solicitações criadas no intervalo, com status atual. Resolução = concluídas da coorte / recebidas; canceladas permanecem no denominador. A comparação de status entre coortes tem idades diferentes.",
  };
  const monthly: Section = {
    title: "Evolução mensal",
    headers: [
      "Mês",
      "Recebidas",
      "Conclusões aprovadas",
      "Recebidas anteriores alinhadas",
      "Conclusões anteriores alinhadas",
    ],
    rows: r.monthly.map((x) => [
      x.month,
      x.received,
      x.completed,
      x.previousReceived,
      x.previousCompleted,
    ]),
    note: "Meses nas bordas podem ser parciais. A série anterior desloca datas pelo número de dias do período, alinhando janelas equivalentes; não representa o mês civil anterior.",
  };
  const sections: Record<ReportKind, Section[]> = {
    overview: [
      general,
      {
        title: "Status atual das recebidas",
        headers: ["Status", "Quantidade"],
        rows: Object.entries(statuses).map(([status, label]) => [
          label,
          r.statuses.find((x) => x.status === status)?.total ?? 0,
        ]),
      },
    ],
    departments: [
      {
        title: "Secretarias",
        headers: [
          "Secretaria",
          "Recebidas",
          "Concluídas",
          "Em andamento",
          "Pendentes",
          "Validação",
          "Resolução (%)",
          "Média (h)",
          "Amostra",
        ],
        rows: r.departments.map((x) => [
          x.name,
          x.total,
          x.completed,
          x.inProgress,
          x.pending,
          x.awaitingValidation,
          x.resolutionRate,
          x.averageHours,
          x.durationSamples,
        ]),
        note: "Contagens: coorte criada no período, status atual. Tempo médio: criação até aprovação das solicitações concluídas no intervalo, inclusive criadas antes dele.",
      },
    ],
    categories: [
      {
        title: "Ranking de categorias",
        headers: [
          "Categoria",
          "Recebidas",
          "Anterior",
          "Participação (%)",
          "Crescimento (%)",
        ],
        rows: r.categories.map((x) => [
          x.name,
          x.total,
          x.previousTotal,
          x.share,
          x.growth,
        ]),
        note: "Sem base anterior, crescimento fica indisponível. Categorias usam o nome registrado na solicitação; nomes históricos são preservados.",
      },
    ],
    regions: [
      {
        title: "Distribuição geográfica",
        headers: [
          "Região ou bairro",
          "Recebidas",
          "Categoria",
          "Quantidade na região",
        ],
        rows: r.regions.flatMap((x) =>
          x.categories.map((c) => [x.name, x.total, c.name, c.total]),
        ),
        note: "Região cadastrada tem preferência; na ausência dela, utiliza-se o bairro informado. Localidade não informada não é um endereço inventado. Região não equivale a bairro.",
      },
    ],
    timing: [
      {
        title: "Tempos de atendimento",
        headers: ["Métrica", "Horas", "Amostra"],
        rows: [
          [
            "Criação até aprovação (média)",
            r.timing.averageHours,
            r.timing.completionSamples,
          ],
          [
            "Criação até aprovação (mediana)",
            r.timing.medianHours,
            r.timing.completionSamples,
          ],
          [
            "Execução do serviço (média)",
            r.timing.averageExecutionHours,
            r.timing.executionSamples,
          ],
          [
            "Submissão até aprovação manual (média)",
            r.timing.averageValidationHours,
            r.timing.validationSamples,
          ],
          [
            "Criação até aprovação anterior (média)",
            r.timing.previousAverageHours,
            null,
          ],
          [
            "Criação até aprovação anterior (mediana)",
            r.timing.previousMedianHours,
            null,
          ],
          [
            "Concluídas da coorte sem data final",
            null,
            r.timing.missingCompletionDates,
          ],
          ["Ainda abertas da coorte", null, r.summary.open],
        ],
        note: "Tempos calculados nas conclusões aprovadas no intervalo. Execução exige início e realização/submissão válidos. Aprovação automática do secretário é excluída do tempo de validação manual. Valores sem histórico suficiente permanecem vazios.",
      },
      openSection("Solicitações abertas há mais tempo", r.oldestOpen),
    ],
    executors: [
      {
        title: "Participação dos executores",
        headers: [
          "Executor",
          "Secretaria atual",
          "Atribuídas",
          "Concluídas em equipe",
          "Em andamento",
          "Conclusões submetidas",
          "Execução (h)",
          "Amostra individual",
        ],
        rows: r.executors.map((x) => [
          x.name,
          x.department,
          x.assigned,
          x.completed,
          x.inProgress,
          x.submitted,
          x.averageExecutionHours,
          x.executionSamples,
        ]),
        note: "Atribuições atuais das solicitações criadas no período. Um serviço com vários executores aparece para cada participante. O tempo individual exige um único executor atribuído, autor da conclusão aprovada, e início registrado; não constitui ranking de eficiência.",
      },
    ],
    monthly: [monthly],
    backlog: [
      {
        title: "Pendências por prioridade",
        headers: ["Prioridade", "Quantidade"],
        rows: Object.entries(reportPriorityLabels).map(([p, label]) => [
          label,
          r.priorities.find((x) => x.priority === p)?.total ?? 0,
        ]),
        note: `Pendências da coorte criada no período. ${r.urgentOpenTotal} demandas abertas de prioridade alta ou urgente. Não há pressuposição de SLA.`,
      },
      {
        title: "Pendências por secretaria",
        headers: [
          "Secretaria",
          "Abertas",
          "Pendentes",
          "Em andamento",
          "Aguardando validação",
        ],
        rows: r.departments.map((x) => [
          x.name,
          x.open,
          x.pending,
          x.inProgress,
          x.awaitingValidation,
        ]),
      },
      openSection("Alta prioridade ou urgentes", r.urgentOpen),
      openSection("Mais antigas", r.oldestOpen),
    ],
  };
  return sections[kind];
}
function validateExportSize(sections: Section[]) {
  if (sections.reduce((sum, s) => sum + s.rows.length, 0) > 10000)
    throw new AppError(
      422,
      "Exportação muito extensa. Reduza o período ou aplique mais filtros",
    );
}
export async function exportReportExcel(
  r: ManagementReport,
  options: ReportOptions,
  kind: ReportKind,
) {
  const sections = reportSections(r, kind);
  validateExportSize(sections);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Urbanize";
  workbook.created = new Date(r.generatedAt);
  const metadata = workbook.addWorksheet("Informações");
  metadata.columns = [{ width: 32 }, { width: 100 }];
  metadata.addRows([
    ["Urbanize", reportTitles[kind]],
    ["Município", `${r.municipality.name} - ${r.municipality.state}`],
    ["Emitido em", new Date(new Date(r.generatedAt).getTime() - 3 * 3600_000)],
    ["Fuso horário", "America/Sao_Paulo"],
    [
      "Período anterior",
      `${date(r.period.previousStart)} até ${date(r.period.previousEndExclusive)} (fim exclusivo)`,
    ],
    ...reportFilterLabels(r, options).map((label) => ["Filtro", label]),
    [
      "Regras",
      "Status e atribuições atuais. Tempos usam aprovação no intervalo. Ausência de amostra não equivale a zero.",
    ],
  ]);
  metadata.getCell("B3").numFmt = "dd/mm/yyyy hh:mm";
  for (const [index, s] of sections.entries()) {
    const sheet = workbook.addWorksheet(
      `${index + 1} ${s.title}`.slice(0, 31).replace(/[\\/*?:\[\]]/g, " "),
    );
    sheet.columns = s.headers.map((header, i) => ({
      header,
      key: String(i),
      width: i === 0 ? 38 : 22,
    }));
    for (const row of s.rows)
      sheet.addRow(
        row.map((value) =>
          value instanceof Date
            ? new Date(value.getTime() - 3 * 3600_000)
            : value,
        ),
      );
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, s.rows.length + 1), column: s.headers.length },
    };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.getRow(1).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF047857" },
      };
    });
    sheet.eachRow((row, rowNumber) => {
      row.eachCell((cell) => {
        cell.alignment = { vertical: "top", wrapText: true };
        if (rowNumber > 1 && typeof cell.value === "number")
          cell.numFmt = "0.##";
      });
    });
    for (const [column, format] of Object.entries(s.formats ?? {}))
      sheet.getColumn(Number(column) + 1).numFmt = format;
    if (s.note) (sheet.addRow([]), sheet.addRow([s.note]));
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
export async function exportReportPdf(
  r: ManagementReport,
  options: ReportOptions,
  kind: ReportKind,
): Promise<Buffer> {
  const sections = reportSections(r, kind);
  validateExportSize(sections);
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin: 40,
    bufferPages: true,
    info: { Title: reportTitles[kind], Author: "Urbanize" },
  });
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const width = doc.page.width - 80;
  const bottom = doc.page.height - 55;
  const logo = path.join(__dirname, "../assets/urbanize-logo.png");
  const sourceLogo = path.join(process.cwd(), "src/assets/urbanize-logo.png");
  doc.image(fs.existsSync(logo) ? logo : sourceLogo, 40, 32, {
    fit: [142, 48],
  });
  doc
    .fillColor("#047857")
    .font("Helvetica-Bold")
    .fontSize(20)
    .text(reportTitles[kind], 200, 40, { width: width - 160 });
  doc
    .fillColor("#334155")
    .fontSize(12)
    .text(`${r.municipality.name} - ${r.municipality.state}`, 200, 70, {
      width: width - 160,
    });
  doc.y = 104;
  doc.x = 40;
  doc
    .font("Helvetica")
    .fontSize(9)
    .text(`Emitido em ${date(r.generatedAt)} | Urbanize Gestão Urbana`, {
      width,
    });
  for (const label of reportFilterLabels(r, options))
    doc.text(label, { width });
  doc
    .moveDown(0.7)
    .fontSize(9)
    .text(
      `Recebidas: ${r.summary.received}  |  Concluídas da coorte: ${r.summary.completed}  |  Resolução: ${number(r.summary.resolutionRate)}%  |  Conclusões no intervalo: ${r.summary.completedInPeriod}`,
      { width },
    );
  doc
    .moveDown(0.4)
    .fillColor("#64748b")
    .text(
      "Coorte = criadas no período, com status atual. Conclusões no intervalo incluem solicitações criadas antes dele. Filtros de status consideram o estado atual.",
      { width },
    );

  const chart =
    kind === "monthly"
      ? r.monthly.map((x) => ({ name: x.month, value: x.received }))
      : kind === "categories"
        ? r.categories
            .slice(0, 8)
            .map((x) => ({ name: x.name, value: x.total }))
        : kind === "departments"
          ? r.departments
              .slice(0, 8)
              .map((x) => ({ name: x.name, value: x.total }))
          : kind === "regions"
            ? r.regions
                .slice(0, 8)
                .map((x) => ({ name: x.name, value: x.total }))
            : kind === "overview"
              ? r.statuses.map((x) => ({
                  name: statuses[x.status],
                  value: x.total,
                }))
              : [];
  if (chart.length) {
    if (doc.y + chart.length * 19 + 42 > bottom) doc.addPage();
    doc
      .moveDown()
      .fillColor("#0f172a")
      .font("Helvetica-Bold")
      .text(
        kind === "monthly"
          ? "Solicitações recebidas por mês"
          : "Distribuição das recebidas (principais grupos)",
        { width },
      );
    let y = doc.y + 10;
    const max = Math.max(1, ...chart.map((x) => x.value));
    for (const item of chart) {
      doc
        .fillColor("#334155")
        .font("Helvetica")
        .fontSize(8)
        .text(item.name, 40, y, { width: 160, height: 14, ellipsis: true });
      doc
        .fillColor("#10b981")
        .rect(210, y, Math.max(0, (item.value / max) * 440), 10)
        .fill();
      doc.fillColor("#334155").text(String(item.value), 660, y, { width: 80 });
      y += 19;
    }
    doc.y = y + 8;
    doc.x = 40;
  }
  for (const s of sections) {
    if (doc.y + 100 > bottom) doc.addPage();
    doc.x = 40;
    doc
      .moveDown()
      .fillColor("#0f172a")
      .font("Helvetica-Bold")
      .fontSize(13)
      .text(s.title, { width });
    if (s.note)
      doc
        .moveDown(0.4)
        .font("Helvetica")
        .fontSize(8)
        .fillColor("#64748b")
        .text(s.note, { width });
    doc.moveDown(0.8);
    const colWidth = width / s.headers.length;
    const renderRow = (cells: string[], header = false) => {
      doc.font(header ? "Helvetica-Bold" : "Helvetica").fontSize(8);
      const height = Math.max(
        24,
        ...cells.map(
          (value) => doc.heightOfString(value, { width: colWidth - 12 }) + 12,
        ),
      );
      if (doc.y + height > bottom) {
        doc.addPage();
        doc.x = 40;
        doc.y = 40;
        if (!header) renderRow(s.headers, true);
      }
      const y = doc.y;
      if (header) doc.fillColor("#047857").rect(40, y, width, height).fill();
      else
        doc
          .strokeColor("#e2e8f0")
          .moveTo(40, y + height)
          .lineTo(40 + width, y + height)
          .stroke();
      cells.forEach((value, i) => {
        doc
          .fillColor(header ? "white" : "#334155")
          .text(value, 46 + i * colWidth, y + 6, { width: colWidth - 12 });
      });
      doc.x = 40;
      doc.y = y + height;
    };
    renderRow(s.headers, true);
    if (!s.rows.length)
      renderRow([
        "Nenhum dado disponível para os filtros selecionados",
        ...s.headers.slice(1).map(() => ""),
      ]);
    for (const row of s.rows)
      renderRow(
        row.map((cell) =>
          cell === null
            ? "Sem dados"
            : cell instanceof Date
              ? date(cell)
              : typeof cell === "number"
                ? number(cell)
                : cell,
        ),
      );
  }
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 20;
    doc
      .font("Helvetica")
      .fontSize(8)
      .fillColor("#64748b")
      .text(
        `Urbanize | ${r.municipality.name} | ${i + 1} / ${pages.count}`,
        40,
        doc.page.height - 30,
        { width, align: "right", lineBreak: false },
      );
  }
  doc.end();
  return completed;
}
