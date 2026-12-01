"use client";

import { useMemo, useState, type FormEvent } from "react";
import {
  calculatePromotionEvaluationPreview,
  PROMOTION_COMPETENCIES,
  PROMOTION_INDICATORS,
  restorePromotionEvaluationInputs,
  type PromotionCompetencyInput,
  type PromotionIndicatorInput,
} from "../../functions/promotion-scoring";
import { saveMonthlyPdi } from "../lib/firebase/data";
import type { MonthlyPdiDocument } from "../lib/firebase/models";

export function MonthlyPdiForm({
  employeeId,
  employeeName,
  year,
  month,
  existing,
  onClose,
  onSaved,
}: {
  employeeId: string;
  employeeName: string;
  year: number;
  month: number;
  existing: MonthlyPdiDocument | null;
  onClose: () => void;
  onSaved: (revision: number) => void;
}) {
  const [inputs, setInputs] = useState(() => restorePromotionEvaluationInputs(existing));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const preview = useMemo(() => calculatePromotionEvaluationPreview(
    inputs.indicators.filter((item) => item.percentage !== "").map((item) => ({ id: item.id, percentage: Number(item.percentage) })),
    inputs.competencies.filter((item) => item.score !== "").map((item) => ({ id: item.id, score: Number(item.score) })),
  ), [inputs]);
  const monthName = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(2020, month - 1, 1)));
  const formatPoints = (value: number | undefined) => value === undefined
    ? "—"
    : value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview.complete) return;
    setSaving(true);
    setError("");
    try {
      const result = await saveMonthlyPdi({
        employeeId,
        indicators: inputs.indicators.map(({ id, percentage }) => ({ id, percentage: Number(percentage) })) as PromotionIndicatorInput[],
        competencies: inputs.competencies.map(({ id, score }) => ({ id, score: Number(score) })) as PromotionCompetencyInput[],
      });
      onSaved(result.revision as number);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Não foi possível salvar o PDI mensal.");
    } finally {
      setSaving(false);
    }
  }

  return <form className="monthly-pdi-form" onSubmit={(event) => void submit(event)}>
    <p>Preencha os indicadores e as competências de <b>{employeeName}</b> referentes a {monthName} de {year}. O registro fica salvo neste mês; editar um PDI já preenchido preserva a versão anterior.</p>
    {error && <div className="live-notice error" role="alert">{error}</div>}
    <div className="promotion-score-form">
      <section className="promotion-review-panel promotion-scoring-section">
        <div className="promotion-scoring-heading"><h4>Indicadores</h4><span>Peso total: 80%</span></div>
        <div className="promotion-indicator-list">{PROMOTION_INDICATORS.map((definition) => {
          const entry = inputs.indicators.find((item) => item.id === definition.id);
          const points = preview.indicators.find((item) => item.id === definition.id)?.points;
          return <div className="promotion-indicator-row" key={definition.id}>
            <div className="promotion-indicator-name"><b>{definition.name}</b><span>Peso {definition.weight}%</span></div>
            <label className="promotion-score-input">Atingimento (%)
              <input type="number" min="0" max="100" step="any" inputMode="decimal" required
                aria-label={`Percentual de atingimento: ${definition.name}`}
                value={entry?.percentage ?? ""}
                onChange={(event) => {
                  const value = event.target.value === "" ? "" : Number(event.target.value);
                  if (value !== "" && (!Number.isFinite(value) || value < 0 || value > 100)) return;
                  setInputs((current) => ({ ...current, indicators: current.indicators.map((item) => item.id === definition.id ? { ...item, percentage: value } : item) }));
                }}/>
              {definition.id === "sector-loss" && <small>Informe a perda; menor perda gera mais pontos.</small>}
            </label>
            <div className="promotion-item-points"><small>Pontos</small><b>{formatPoints(points)}</b></div>
          </div>;
        })}</div>
        <div className="promotion-subtotal"><span>Subtotal dos indicadores</span><b>{formatPoints(preview.indicatorTotal)}</b></div>
      </section>
      <section className="promotion-review-panel promotion-scoring-section">
        <div className="promotion-scoring-heading"><h4>Competências</h4><span>Peso total: 40%</span></div>
        <div className="promotion-competency-list">{PROMOTION_COMPETENCIES.map((definition) => {
          const entry = inputs.competencies.find((item) => item.id === definition.id);
          const points = preview.competencies.find((item) => item.id === definition.id)?.points;
          return <div className="promotion-indicator-row" key={definition.id}>
            <div className="promotion-indicator-name"><b>{definition.name}</b><span>Peso individual: {definition.weight}%</span></div>
            <div className="promotion-competency-scale"><span className="promotion-competency-scale-label">Nota</span>
              <div className="promotion-competency-options" role="radiogroup" aria-label={`Nota da competência: ${definition.name}`}>
                {[1, 2, 3, 4, 5].map((score) => <button key={score} type="button" role="radio"
                  aria-checked={entry?.score === score} className={`promotion-competency-option${entry?.score === score ? " is-selected" : ""}`}
                  onClick={() => setInputs((current) => ({ ...current, competencies: current.competencies.map((item) => item.id === definition.id ? { ...item, score } : item) }))}>{score}</button>)}
              </div>
            </div>
            <div className="promotion-item-points"><small>Pontos</small><b>{formatPoints(points)}</b></div>
          </div>;
        })}</div>
        <div className="promotion-subtotal"><span>Subtotal das competências</span><b>{formatPoints(preview.competenceTotal)}</b></div>
      </section>
    </div>
    <section className="promotion-result-panel" aria-live="polite">
      <h4>Soma dos critérios do PDI mensal</h4>
      <div className="promotion-result-grid"><div><span>Indicadores</span><b>{formatPoints(preview.indicatorTotal)}</b></div>
        <div><span>Limite-base dos indicadores</span><b>{formatPoints(preview.indicatorBase)}</b></div>
        <div><span>Pontos extras por superação</span><b>{formatPoints(preview.extraScore)}</b></div>
        <div><span>Competências</span><b>{formatPoints(preview.competenceTotal)}</b></div>
        <div className="promotion-final-result"><span>Nota do mês</span><b>{formatPoints(preview.finalScore)} / 120</b></div>
        <div><span>Classificação</span><b>{preview.classification ?? "—"}</b></div>
      </div>
      {!preview.complete && <p className="promotion-validation-note">Preencha os oito indicadores e as cinco competências para salvar a nota mensal.</p>}
    </section>
    <div className="dialog-actions"><button type="button" className="button button-outline" onClick={onClose}>Cancelar</button>
      <button type="submit" className="button button-primary" disabled={!preview.complete || saving}>{saving ? "Salvando…" : existing ? "Salvar nova revisão" : "Salvar PDI do mês"}</button>
    </div>
  </form>;
}
