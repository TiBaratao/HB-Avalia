"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Star } from "@phosphor-icons/react";
import { CompanyLogo } from "./CompanyLogo";
import {
  loadPublicCustomerFeedbackForm,
  sendPublicCustomerFeedback,
  type PublicCustomerFeedbackForm as PublicForm,
} from "../lib/customer-feedback-api";

export function CustomerFeedbackForm({ token }: { token: string }) {
  const [form, setForm] = useState<PublicForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [overallRating, setOverallRating] = useState(0);
  const [comment, setComment] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    let active = true;
    loadPublicCustomerFeedbackForm(token)
      .then((result) => {
        if (!active) return;
        setForm(result);
        setLoadError("");
      })
      .catch((loadFailure: unknown) => {
        if (active) setLoadError(loadFailure instanceof Error ? loadFailure.message : "Não foi possível abrir esta avaliação.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    if (!overallRating) {
      setError("Selecione uma nota para sua experiência no Açougue.");
      return;
    }

    setBusy(true);
    try {
      await sendPublicCustomerFeedback({
        token,
        overallRating,
        comment: comment.trim(),
        website,
      });
      setSubmitted(true);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Não foi possível enviar sua avaliação. Tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  return <main className="customer-feedback-page">
    <section className="customer-feedback-card">
      <div className="customer-feedback-brand"><CompanyLogo className="auth-company-logo"/></div>
      {loading ? <div className="customer-feedback-state" role="status"><span className="customer-feedback-spinner"/><p>Carregando avaliação…</p></div>
        : loadError ? <div className="customer-feedback-state" role="alert"><h1>Este QR Code não está disponível</h1><p>{loadError}</p></div>
          : submitted ? <div className="customer-feedback-state customer-feedback-thanks" role="status"><span aria-hidden="true">✓</span><h1>Obrigado pela sua avaliação!</h1><p>Sua opinião nos ajuda a melhorar o Açougue do {form?.companyName}.</p></div>
            : form && <>
              <span className="customer-feedback-eyebrow">SUA OPINIÃO IMPORTA</span>
              <h1>Avalie o Açougue</h1>
              <p className="customer-feedback-intro">{form.companyName}{form.location.marketName
                ? ` · ${form.location.marketName}`
                : form.location.kind === "CASHIER" ? ` · ${form.location.name}` : ""}</p>
              <form className="customer-feedback-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
                <fieldset className="customer-feedback-question">
                  <legend>Como foi sua experiência no Açougue?</legend>
                  <RatingInput label="Avaliação do Açougue" value={overallRating} onChange={setOverallRating}/>
                </fieldset>

                <label className="customer-feedback-comment-label">Comentário <span>opcional</span>
                  <textarea value={comment} onChange={(event) => setComment(event.target.value)} maxLength={1000} rows={4} placeholder="Conte o que podemos melhorar…"/>
                  <small>{comment.length}/1.000</small>
                </label>
                <label className="customer-feedback-honeypot" aria-hidden="true" tabIndex={-1}>Não preencher<input value={website} onChange={(event) => setWebsite(event.target.value)} autoComplete="off" tabIndex={-1}/></label>
                {error && <p className="customer-feedback-error" role="alert">{error}</p>}
                <button type="submit" className="customer-feedback-submit" disabled={busy}>{busy ? "Enviando…" : "Enviar avaliação"}</button>
                <p className="customer-feedback-privacy">Sua avaliação é anônima e será usada para melhorar nosso atendimento.</p>
              </form>
            </>}
    </section>
  </main>;
}

function RatingInput({ label, value, onChange }: { label: string; value: number; onChange: (rating: number) => void }) {
  return <div className="customer-feedback-stars" role="group" aria-label={label}>
    {Array.from({ length: 5 }, (_, index) => {
      const rating = index + 1;
      return <button key={rating} type="button" aria-pressed={value === rating} aria-label={`${rating} ${rating === 1 ? "estrela" : "estrelas"}`} onClick={() => onChange(rating)}>
        <Star size={34} weight={value >= rating ? "fill" : "regular"} aria-hidden="true"/>
      </button>;
    })}
  </div>;
}
