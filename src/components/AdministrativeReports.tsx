"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  correctOrganizationReport,
  createOrganizationReport,
  loadOrganizationReportDirectory,
  loadOrganizationReportRevisions,
  loadOrganizationReports,
  type AdministrativeReport,
  type AdministrativeReportCursor,
  type AdministrativeReportRevision,
  type OrganizationReportStore,
  type OrganizationReportTarget,
} from "@/lib/firebase/data";
import type { AdministrativeReportCategory } from "@/lib/firebase/models";

const categoryLabels: Record<AdministrativeReportCategory, string> = {
  POSITIVE: "Positivo",
  NEGATIVE: "Negativo",
  INFORMATIVE: "Informativo",
};

function displayDate(value: string | null) {
  if (!value) return "Não informada";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Não informada" : date.toLocaleDateString("pt-BR");
}

function displayDateTime(value: string | null) {
  if (!value) return "Não informada";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Não informada" : date.toLocaleString("pt-BR");
}

function localDateValue(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function dateToIso(value: string) {
  return value || null;
}

function roleLabel(role: "LEADER" | "EMPLOYEE") {
  return role === "LEADER" ? "Líder" : "Colaborador";
}

type ReportTargetSummary = Pick<OrganizationReportTarget, "uid" | "name" | "role"> & {
  storeId?: string;
  storeName?: string;
};

export function OrganizationReportsWorkspace() {
  const [stores, setStores] = useState<OrganizationReportStore[]>([]);
  const [members, setMembers] = useState<OrganizationReportTarget[]>([]);
  const [search, setSearch] = useState("");
  const [storeFilter, setStoreFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState<"" | "LEADER" | "EMPLOYEE">("");
  const [selectedUid, setSelectedUid] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    loadOrganizationReportDirectory()
      .then((directory) => {
        if (!active) return;
        setStores(directory.stores);
        setMembers(directory.members);
        setLoadError("");
      })
      .catch((error: unknown) => {
        if (active) setLoadError(error instanceof Error ? error.message : "Não foi possível carregar as pessoas.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [attempt]);

  const term = search.trim().toLocaleLowerCase("pt-BR");
  const visibleMembers = useMemo(() => members.filter((member) =>
    (!storeFilter || member.storeId === storeFilter)
    && (!roleFilter || member.role === roleFilter)
    && (!term || member.name.toLocaleLowerCase("pt-BR").includes(term)),
  ).sort((first, second) => first.name.localeCompare(second.name, "pt-BR")), [members, roleFilter, storeFilter, term]);
  const selectedMember = members.find((member) => member.uid === selectedUid);

  return <>
    <header className="live-page-heading">
      <div><h1>Relatos administrativos</h1><p>Registre e consulte relatos de líderes e colaboradores das lojas.</p></div>
    </header>
    {loadError && <div className="live-notice error" role="alert">{loadError}<button type="button" className="button button-outline button-small" onClick={() => setAttempt((value) => value + 1)}>Tentar novamente</button></div>}
    <section className="live-panel administrative-report-directory">
      <div className="live-panel-heading"><div><h2>Buscar pessoa</h2><p>Selecione um líder ou colaborador para consultar o histórico ou registrar um relato.</p></div></div>
      <div className="filter-bar" role="search">
        <label className="filter-field filter-field-grow">Nome<input type="search" className="filter-input" value={search} onChange={(event) => { setSearch(event.target.value); setSelectedUid(""); }} placeholder="Buscar pelo nome"/></label>
        <label className="filter-field">Loja<select className="filter-input" value={storeFilter} onChange={(event) => { setStoreFilter(event.target.value); setSelectedUid(""); }}><option value="">Todas as lojas</option>{stores.map((store) => <option key={store.storeId} value={store.storeId}>{store.name}</option>)}</select></label>
        <label className="filter-field">Perfil<select className="filter-input" value={roleFilter} onChange={(event) => { setRoleFilter(event.target.value as "" | "LEADER" | "EMPLOYEE"); setSelectedUid(""); }}><option value="">Todos</option><option value="LEADER">Líderes</option><option value="EMPLOYEE">Colaboradores</option></select></label>
      </div>
      {loading ? <p role="status">Carregando pessoas…</p> : visibleMembers.length ? <div className="task-list-live administrative-report-targets">
        {visibleMembers.map((member) => <button
          type="button"
          className={`task-live administrative-report-target${selectedUid === member.uid ? " selected" : ""}`}
          key={member.uid}
          aria-pressed={selectedUid === member.uid}
          onClick={() => setSelectedUid(member.uid)}
        >
          <span className="live-avatar" aria-hidden="true">{member.name.trim().slice(0, 1).toLocaleUpperCase("pt-BR") || "?"}</span>
          <span className="task-live-copy"><b>{member.name}</b><small>{roleLabel(member.role)} · {member.storeName}{member.status === "INACTIVE" ? " · Inativo" : ""}</small></span>
          <span className="text-link">Ver relatos</span>
        </button>)}
      </div> : <p className="empty-inline">{members.length ? "Nenhuma pessoa corresponde aos filtros." : "Não há líderes ou colaboradores vinculados às lojas."}</p>}
    </section>
    {selectedMember && <AdministrativeReportsPanel
      key={selectedMember.uid}
      target={selectedMember}
      stores={stores}
      allowCreate
      allowCorrection
    />}
  </>;
}

export function AdministrativeReportsPanel({
  target,
  stores = [],
  allowCreate = false,
  allowCorrection = false,
  compact = false,
}: {
  target: ReportTargetSummary;
  stores?: OrganizationReportStore[];
  allowCreate?: boolean;
  allowCorrection?: boolean;
  compact?: boolean;
}) {
  const [reports, setReports] = useState<AdministrativeReport[]>([]);
  const [nextCursor, setNextCursor] = useState<AdministrativeReportCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [category, setCategory] = useState<AdministrativeReportCategory>("INFORMATIVE");
  const [description, setDescription] = useState("");
  const [incidentStoreId, setIncidentStoreId] = useState(target.storeId ?? stores[0]?.storeId ?? "");
  const [occurredAt, setOccurredAt] = useState("");
  const [editingReportId, setEditingReportId] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const page = await loadOrganizationReports(target.uid);
      setReports(page.reports);
      setNextCursor(page.nextCursor);
    } catch (loadFailure) {
      setError(loadFailure instanceof Error ? loadFailure.message : "Não foi possível carregar os relatos.");
    } finally {
      setLoading(false);
    }
  }, [target.uid]);

  useEffect(() => { void refresh(); }, [refresh, attempt]);

  async function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await createOrganizationReport({
        targetUid: target.uid,
        category,
        description,
        incidentStoreId,
        occurredAt: dateToIso(occurredAt),
      });
      setCategory("INFORMATIVE");
      setDescription("");
      setOccurredAt("");
      setNotice("Relato registrado no histórico.");
      await refresh();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Não foi possível registrar o relato.");
    } finally {
      setBusy(false);
    }
  }

  async function submitCorrection(event: FormEvent<HTMLFormElement>, report: AdministrativeReport) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await correctOrganizationReport({
        reportId: report.id,
        category: String(formData.get("category")) as AdministrativeReportCategory,
        description: String(formData.get("description") ?? ""),
        incidentStoreId: String(formData.get("incidentStoreId") ?? ""),
        occurredAt: dateToIso(String(formData.get("occurredAt") ?? "")),
        reason: String(formData.get("reason") ?? ""),
      });
      setEditingReportId("");
      setNotice("Relato retificado. A versão anterior foi mantida no histórico.");
      await refresh();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Não foi possível retificar o relato.");
    } finally {
      setBusy(false);
    }
  }

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    setError("");
    try {
      const page = await loadOrganizationReports(target.uid, nextCursor);
      setReports((current) => [...current, ...page.reports]);
      setNextCursor(page.nextCursor);
    } catch (loadFailure) {
      setError(loadFailure instanceof Error ? loadFailure.message : "Não foi possível carregar mais relatos.");
    } finally {
      setLoadingMore(false);
    }
  }

  return <section className={`live-panel administrative-reports-panel${compact ? " is-compact" : ""}`}>
    <div className="live-panel-heading">
      <div><h2>{compact ? "Relatos" : `Relatos de ${target.name}`}</h2><p>{roleLabel(target.role)}{target.storeName ? ` · ${target.storeName}` : ""}</p></div>
      {reports.length > 0 && <span className="status-chip">{reports.length}{nextCursor ? "+" : ""} {reports.length === 1 ? "relato carregado" : "relatos carregados"}</span>}
    </div>
    {notice && <p className="live-notice success" role="status">{notice}</p>}
    {error && <p className="live-notice error" role="alert">{error}<button type="button" className="button button-outline button-small" onClick={() => setAttempt((value) => value + 1)}>Tentar novamente</button></p>}
    {allowCreate && <form className="administrative-report-form" onSubmit={(event) => void submitReport(event)}>
      <div className="administrative-report-form-heading"><h3>Novo relato</h3><span>O registro será associado ao seu perfil administrativo.</span></div>
      <div className="administrative-report-fields">
        <label>Classificação<select className="filter-input" value={category} onChange={(event) => setCategory(event.target.value as AdministrativeReportCategory)}>
          <option value="POSITIVE">Positivo</option><option value="NEGATIVE">Negativo</option><option value="INFORMATIVE">Informativo</option>
        </select></label>
        <label>Loja do acontecimento<select className="filter-input" value={incidentStoreId} onChange={(event) => setIncidentStoreId(event.target.value)} required>
          {stores.map((store) => <option key={store.storeId} value={store.storeId}>{store.name}</option>)}
        </select></label>
        <label>Data do acontecimento <span className="subtle-note">(opcional)</span><input className="filter-input" type="date" value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)}/></label>
      </div>
      <label className="comment-label">Descrição<textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={4} maxLength={4000} required placeholder="Descreva o acontecimento de forma clara e objetiva…"/></label>
      <div className="form-footer"><span>{description.length}/4000 caracteres</span><button type="submit" className="button button-primary" disabled={busy || !description.trim() || !incidentStoreId}>{busy ? "Enviando…" : "Enviar relato"}</button></div>
    </form>}
    <div className="administrative-report-list" aria-live="polite">
      {loading ? <p role="status">Carregando histórico…</p> : reports.map((report) => <ReportCard
        key={report.id}
        report={report}
        stores={stores}
        allowCorrection={allowCorrection}
        editing={editingReportId === report.id}
        busy={busy}
        onEdit={() => { setEditingReportId(report.id); setError(""); }}
        onCancelEdit={() => setEditingReportId("")}
        onCorrect={(event) => void submitCorrection(event, report)}
      />)}
      {!loading && !reports.length && <p className="empty-inline">Ainda não há relatos registrados para esta pessoa.</p>}
    </div>
    {nextCursor && <button type="button" className="button button-outline administrative-report-more" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Carregando…" : "Carregar relatos anteriores"}</button>}
  </section>;
}

function ReportCard({
  report,
  stores,
  allowCorrection,
  editing,
  busy,
  onEdit,
  onCancelEdit,
  onCorrect,
}: {
  report: AdministrativeReport;
  stores: OrganizationReportStore[];
  allowCorrection: boolean;
  editing: boolean;
  busy: boolean;
  onEdit: () => void;
  onCancelEdit: () => void;
  onCorrect: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return <article className={`administrative-report-entry category-${report.category.toLocaleLowerCase("en-US")}`}>
    <header className="administrative-report-entry-heading">
      <span className={`administrative-report-category category-${report.category.toLocaleLowerCase("en-US")}`}>{categoryLabels[report.category]}</span>
      <span className="administrative-report-entry-date">Registrado em {displayDateTime(report.createdAt)}</span>
    </header>
    <p className="administrative-report-description">{report.description}</p>
    <p className="administrative-report-meta">
      Relato de <b>{report.reporterName}</b> · Acontecimento em <b>{report.incidentStoreName}</b>
      {report.occurredAt ? ` · Data do acontecimento: ${displayDate(report.occurredAt)}` : ""}
      {report.revisionCount > 1 ? ` · Retificado ${report.revisionCount - 1} ${report.revisionCount === 2 ? "vez" : "vezes"}` : ""}
    </p>
    {allowCorrection && <div className="administrative-report-actions">
      <ReportRevisionHistory report={report}/>
      <button type="button" className="text-link" onClick={editing ? onCancelEdit : onEdit}>{editing ? "Cancelar retificação" : "Retificar relato"}</button>
    </div>}
    {editing && <form className="administrative-report-correction" onSubmit={onCorrect}>
      <div className="administrative-report-fields">
        <label>Classificação<select className="filter-input" name="category" defaultValue={report.category}><option value="POSITIVE">Positivo</option><option value="NEGATIVE">Negativo</option><option value="INFORMATIVE">Informativo</option></select></label>
        <label>Loja do acontecimento<select className="filter-input" name="incidentStoreId" defaultValue={report.incidentStoreId} required>{stores.map((store) => <option key={store.storeId} value={store.storeId}>{store.name}</option>)}</select></label>
        <label>Data do acontecimento<input className="filter-input" type="date" name="occurredAt" defaultValue={localDateValue(report.occurredAt)}/></label>
      </div>
      <label className="comment-label">Descrição<textarea name="description" rows={4} maxLength={4000} required defaultValue={report.description}/></label>
      <label className="comment-label">Motivo da retificação<textarea name="reason" rows={2} maxLength={1000} minLength={8} required placeholder="Explique o motivo da correção…"/></label>
      <div className="form-buttons"><button type="button" className="button button-outline" disabled={busy} onClick={onCancelEdit}>Cancelar</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? "Salvando…" : "Salvar retificação"}</button></div>
    </form>}
  </article>;
}

function ReportRevisionHistory({ report }: { report: AdministrativeReport }) {
  const [expanded, setExpanded] = useState(false);
  const [revisions, setRevisions] = useState<AdministrativeReportRevision[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function load(cursor?: number) {
    setLoading(true);
    setError("");
    try {
      const page = await loadOrganizationReportRevisions(report.id, cursor);
      setRevisions((current) => cursor === undefined ? page.revisions : [...current, ...page.revisions]);
      setNextCursor(page.nextCursor);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Não foi possível carregar o histórico de alterações.");
    } finally {
      setLoading(false);
    }
  }

  return <div className="administrative-report-history">
    <button type="button" className="text-link" aria-expanded={expanded} onClick={() => {
      const next = !expanded;
      setExpanded(next);
      if (next && !revisions.length) void load();
    }}>{expanded ? "Ocultar histórico" : "Ver histórico de alterações"}</button>
    {expanded && <div className="administrative-report-revisions">
      {error && <p className="form-alert error" role="alert">{error}</p>}
      {loading && !revisions.length && <p role="status">Carregando histórico…</p>}
      {revisions.map((revision) => <div className="administrative-report-revision" key={revision.id}>
        <b>Versão {revision.revision} · {revision.action === "CREATED" ? "Registro original" : "Retificação"}</b>
        <small>{categoryLabels[revision.category]} · {revision.changedByName} · {displayDateTime(revision.changedAt)}</small>
        <p>{revision.description}</p>
        {revision.reason && <small>Motivo: {revision.reason}</small>}
      </div>)}
      {nextCursor !== null && <button type="button" className="button button-outline button-small" disabled={loading} onClick={() => void load(nextCursor)}>{loading ? "Carregando…" : "Carregar versões anteriores"}</button>}
    </div>}
  </div>;
}

export function AdministrativeReportsReadOnly({
  target,
  compact = true,
}: {
  target: ReportTargetSummary;
  compact?: boolean;
}) {
  return <AdministrativeReportsPanel target={target} compact={compact}/>;
}
