"use client";

import { useCallback, useEffect, useState } from "react";
import {
  loadAnnualPdi,
  sendAnnualPdiClosure,
} from "../lib/firebase/data";
import type {
  AnnualPdiClosureDocument,
  AnnualPdiLeaderSummary,
  MonthlyPdiDocument,
} from "../lib/firebase/models";
import { Modal } from "./ui/modal";
import { MonthlyPdiForm } from "./MonthlyPdiForm";

type LeaderData = { role: "LEADER"; year: number; summaries: AnnualPdiLeaderSummary[] };
type AdminData = { role: "ADMIN"; year: number; closures: AnnualPdiClosureDocument[] };
type PanelData = LeaderData | AdminData;

const monthName = (month: number) => new Intl.DateTimeFormat("pt-BR", {
  month: "long",
  timeZone: "UTC",
}).format(new Date(Date.UTC(2020, month - 1, 1)));

function saoPauloPeriod() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "numeric",
  }).formatToParts(new Date());
  return {
    year: Number(parts.find((part) => part.type === "year")?.value),
    month: Number(parts.find((part) => part.type === "month")?.value),
  };
}

function score(value: number | null, scale: string | undefined) {
  return value === null ? "—" : `${value.toFixed(2)}${scale === "PDI_POINTS" ? " / 120" : ""}`;
}

function sentDate(value: unknown) {
  if (typeof value !== "string") return "data indisponível";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("pt-BR") : "data indisponível";
}

function MonthGrid({ months, scale }: {
  months: AnnualPdiClosureDocument["months"];
  scale?: string;
}) {
  return <div className="annual-pdi-month-grid">
    {months.map((month) => <div className="annual-pdi-month" key={month.month}>
      <span>{monthName(month.month)}</span>
      <b>{score(month.average, scale)}</b>
      <small>{month.monthlyPdi ? "PDI preenchido" : `${month.evaluationCount} ${month.evaluationCount === 1 ? "avaliação" : "avaliações"}`}</small>
    </div>)}
  </div>;
}

export function AnnualPdiClosurePanel({ role, employeeId }: {
  role: "ADMIN" | "LEADER";
  employeeId?: string;
}) {
  const [year, setYear] = useState(() => saoPauloPeriod().year);
  const [data, setData] = useState<PanelData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyEmployeeId, setBusyEmployeeId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<{ employeeId: string; employeeName: string; month: number; record: MonthlyPdiDocument | null } | null>(null);
  const { year: currentYear, month: currentMonth } = saoPauloPeriod();
  const yearClosed = year < currentYear;

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await loadAnnualPdi(year);
      if (result.role !== role) throw new Error("Seu perfil mudou. Atualize a página para continuar.");
      setData(result);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Não foi possível carregar os fechamentos.");
    } finally {
      setLoading(false);
    }
  }, [role, year]);

  useEffect(() => { void refresh(); }, [refresh]);

  const send = async (employeeId: string, resend: boolean) => {
    setBusyEmployeeId(employeeId);
    setError("");
    setNotice("");
    try {
      await sendAnnualPdiClosure(employeeId, year, resend);
      setNotice(resend
        ? "Nova revisão encaminhada ao administrador. A versão anterior foi preservada no histórico."
        : "Fechamento anual encaminhado ao administrador da loja.");
      await refresh();
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : "Não foi possível encaminhar o fechamento.");
    } finally {
      setBusyEmployeeId("");
    }
  };

  const closePdiEditor = useCallback(() => setEditing(null), []);

  return <section className="live-panel annual-pdi-panel" aria-labelledby="annual-pdi-title">
    <div className="live-panel-heading annual-pdi-heading">
      <div>
        <h2 id="annual-pdi-title">{role === "LEADER" ? "Notas mensais do PDI" : "Fechamentos anuais recebidos"}</h2>
        <p>{role === "LEADER"
          ? "Preencha uma avaliação por colaborador no mês atual. A nota fica registrada no mês; o resumo anual será enviado após o encerramento do ano civil."
          : "Resumos anuais enviados pelas lideranças para esta loja."}</p>
      </div>
      <label className="annual-pdi-year">Ano
        <input type="number" min="1" max="9999" step="1" value={year}
          onChange={(event) => {
            const nextYear = Number(event.target.value);
            if (Number.isInteger(nextYear) && nextYear >= 1 && nextYear <= 9999) setYear(nextYear);
          }}/>
      </label>
    </div>

    {error && <div className="live-notice error" role="alert">{error}</div>}
    {notice && <div className="live-notice" role="status">{notice}</div>}
    {loading && <p className="annual-pdi-empty" role="status">Carregando o resumo de {year}…</p>}

    {!loading && role === "LEADER" && data?.role === "LEADER" && (
      data.summaries.filter(({ employee }) => !employeeId || employee.uid === employeeId).length ? <div className="annual-pdi-list">{data.summaries.filter(({ employee }) => !employeeId || employee.uid === employeeId).map(({ employee, summary, closure }) => (
        <article className="annual-pdi-card" key={employee.uid}>
          <div className="annual-pdi-card-heading">
            <div><h3>{employee.name}</h3><p>{employee.positionTitle || "Cargo não informado"}</p></div>
            <span className="annual-pdi-coverage">Cobertura <b>{summary.coverage}/12</b></span>
          </div>
          <MonthGrid months={summary.months} scale={summary.scoreScale}/>
          {year === currentYear ? <div className="annual-pdi-current-month">
            <div><b>PDI de {monthName(currentMonth)}</b><small>{summary.months[currentMonth - 1]?.monthlyPdi
              ? `Já preenchido · revisão ${summary.months[currentMonth - 1].monthlyPdi?.revision}`
              : "Ainda não preenchido neste mês"}</small></div>
            <button type="button" className="button button-primary button-small"
              onClick={() => setEditing({
                employeeId: employee.uid,
                employeeName: employee.name,
                month: currentMonth,
                record: summary.months[currentMonth - 1]?.monthlyPdi ?? null,
              })}>
              {summary.months[currentMonth - 1]?.monthlyPdi ? "Editar PDI do mês" : "Preencher PDI do mês"}
            </button>
          </div> : <p className="annual-pdi-empty">Para preencher o PDI mensal, selecione o ano atual ({currentYear}).</p>}
          <div className="annual-pdi-summary-row">
            <span>Média anual <b>{score(summary.average, summary.scoreScale)}</b></span>
            {closure && <small>Enviado em {sentDate(closure.submittedAt)} · revisão {closure.revision}</small>}
          </div>
          {yearClosed ? <button type="button" className="button button-primary button-small annual-pdi-send"
            disabled={busyEmployeeId === employee.uid || summary.coverage === 0}
            onClick={() => void send(employee.uid, Boolean(closure))}>
            {busyEmployeeId === employee.uid ? "Enviando…" : summary.coverage === 0 ? "Preencha o PDI mensal antes do envio" : closure ? "Atualizar fechamento anual (nova revisão)" : "Enviar resumo anual ao administrador"}
          </button> : <p className="annual-pdi-empty">{summary.coverage === 0 ? "Preencha ao menos um PDI mensal para habilitar o fechamento." : `O resumo anual poderá ser enviado a partir de 1º de janeiro de ${year + 1}.`}</p>}
        </article>
      ))}</div> : <p className="annual-pdi-empty">Não há colaboradores ativos nas suas equipes atuais.</p>
    )}

    {!loading && role === "ADMIN" && data?.role === "ADMIN" && (
      data.closures.length ? <div className="annual-pdi-list">{[...data.closures]
        .sort((first, second) => first.employeeName.localeCompare(second.employeeName, "pt-BR"))
        .map((closure) => <article className="annual-pdi-card" key={closure.id ?? `${closure.employeeId}_${closure.year}`}>
          <div className="annual-pdi-card-heading">
            <div><h3>{closure.employeeName}</h3><p>{closure.storeName} · enviado por {closure.leaderName}</p></div>
            <span className="annual-pdi-coverage">Cobertura <b>{closure.coverage}/12</b></span>
          </div>
          <MonthGrid months={closure.months} scale={closure.scoreScale}/>
          <div className="annual-pdi-summary-row">
            <span>Média anual <b>{score(closure.average, closure.scoreScale)}</b></span>
            <small>Enviado em {sentDate(closure.submittedAt)} · revisão {closure.revision}</small>
          </div>
        </article>)}
      </div> : <p className="annual-pdi-empty">Nenhum fechamento anual recebido para {year} nesta loja.</p>
    )}
    {editing && <Modal className="demo-dialog monthly-pdi-dialog" title={`PDI mensal · ${monthName(editing.month)} de ${year}`} onClose={closePdiEditor} closeOnScrim={false}>
      <MonthlyPdiForm key={`${editing.employeeId}_${year}_${editing.month}_${editing.record?.revision ?? 0}`}
        employeeId={editing.employeeId} employeeName={editing.employeeName} year={year} month={editing.month}
        existing={editing.record} onClose={closePdiEditor}
        onSaved={(revision) => {
          setEditing(null);
          setNotice(`PDI mensal salvo. Revisão ${revision} registrada.`);
          void refresh();
        }}/>
    </Modal>}
  </section>;
}
