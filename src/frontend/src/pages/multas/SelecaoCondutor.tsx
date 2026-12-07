import { useId } from 'react';
import type { ChangeEvent } from 'react';
import { Badge, Checkbox, Select, Textarea } from '../../components/ui';
import {
  LABELS_CONFIANCA_CANDIDATO,
  LABELS_ORIGEM_EVIDENCIA,
} from '../../types/multa';
import type { SugestaoMotoristas } from '../../types/multa';
import type { Motorista } from '../../types/motorista';
import { MOTIVO_MAXIMO } from './decisaoCondutor';
import type { EscolhaCondutor, ModoCondutor } from './decisaoCondutor';

interface SelecaoCondutorProps {
  sugestao: SugestaoMotoristas | null;
  buscando: boolean;
  erroBusca: string;
  /** A busca só ocorre com veículo permitido e horário válido. */
  buscaDisponivel: boolean;
  motoristas: Motorista[];
  /** Nome do motorista hoje vinculado (`undefined` = sem vínculo). */
  motoristaAtualNome?: string;
  /** Multa já gravada: habilita remover/registrar "sem vínculo". */
  edicao: boolean;
  escolha: EscolhaCondutor;
  onChange: (escolha: EscolhaCondutor) => void;
  /** Motivo da decisão pendente; `null` se nada a registrar. */
  exigeMotivo: boolean;
  /** Mensagem do que falta para enviar a decisão (aria-describedby da confirmação). */
  pendencia: string | null;
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/**
 * BL25/RN17 - Candidatos a condutor a partir de viagens/ordens efetivamente realizadas.
 * São apenas sugestões: escolher não grava nada; é preciso confirmar explicitamente.
 * Usa radios nativos (setas do teclado) e regiões `status` para o leitor de tela.
 */
export function SelecaoCondutor({
  sugestao,
  buscando,
  erroBusca,
  buscaDisponivel,
  motoristas,
  motoristaAtualNome,
  edicao,
  escolha,
  onChange,
  exigeMotivo,
  pendencia,
}: SelecaoCondutorProps) {
  const base = useId();
  const idMotivo = `${base}-motivo`;
  const idPendencia = `${base}-pendencia`;

  const alterar = (parcial: Partial<EscolhaCondutor>) =>
    // Qualquer mudança de escolha invalida a confirmação anterior.
    onChange({ ...escolha, ...parcial, confirmado: false });

  const escolherModo = (modo: ModoCondutor, candidatoMotoristaId: number | null = null) =>
    alterar({ modo, candidatoMotoristaId });

  const temDecisao = escolha.modo !== 'inalterado';
  const resumoBusca = buscando
    ? 'Buscando viagens e ordens do veículo no horário da infração…'
    : sugestao
      ? `${sugestao.candidatos.length} candidato(s) encontrado(s) para o horário informado.`
      : '';

  return (
    <fieldset className="mt-2 rounded-lg border border-border p-4">
      <legend className="px-1 font-display text-sm font-semibold text-text-secondary">
        Condutor da infração
      </legend>

      <p className="mb-3 text-xs text-text-muted">
        As sugestões vêm de viagens e ordens efetivamente realizadas do veículo. Servem de apoio: a
        responsabilidade só é registrada depois da sua decisão explícita e não implica
        penalização automática.
      </p>

      <div role="status" aria-live="polite" className="sr-only">
        {resumoBusca}
      </div>

      {!buscaDisponivel && (
        <p className="mb-3 text-sm text-text-muted">
          Informe o veículo e a data/hora da infração para ver sugestões de condutor.
        </p>
      )}
      {buscando && (
        <p className="mb-3 text-sm text-text-muted" aria-hidden="true">
          Buscando sugestões…
        </p>
      )}
      {erroBusca && (
        <p role="alert" className="mb-3 rounded-md border border-danger/25 bg-danger-soft p-2.5 text-sm text-danger-strong">
          Não foi possível obter sugestões: {erroBusca} Você ainda pode escolher o motorista manualmente.
        </p>
      )}

      {sugestao && sugestao.avisos.length > 0 && (
        <ul className="mb-3 grid gap-1.5" aria-label="Avisos da busca">
          {sugestao.avisos.map((aviso) => (
            <li
              key={aviso.codigo}
              className="rounded-md border border-warning/30 bg-warning-bg p-2.5 text-sm text-warning"
            >
              {aviso.mensagem}
            </li>
          ))}
        </ul>
      )}

      <div role="radiogroup" aria-label="Decisão sobre o condutor" className="grid gap-2">
        <label className="flex items-start gap-2 rounded-md border border-border p-2.5 text-sm">
          <input
            type="radio"
            name={`${base}-condutor`}
            className="mt-1 h-4 w-4 accent-primary"
            checked={escolha.modo === 'inalterado'}
            onChange={() => escolherModo('inalterado')}
          />
          <span>
            {edicao && motoristaAtualNome
              ? `Manter o vínculo atual (${motoristaAtualNome})`
              : edicao
                ? 'Manter sem vínculo por enquanto (não registrar decisão)'
                : 'Registrar sem condutor por enquanto'}
          </span>
        </label>

        {sugestao?.candidatos.map((c) => {
          const idJustificativa = `${base}-just-${c.motorista_id}`;
          return (
            <label
              key={c.motorista_id}
              className="flex items-start gap-2 rounded-md border border-border p-2.5 text-sm"
            >
              <input
                type="radio"
                name={`${base}-condutor`}
                className="mt-1 h-4 w-4 accent-primary"
                checked={escolha.modo === 'candidato' && escolha.candidatoMotoristaId === c.motorista_id}
                onChange={() => escolherModo('candidato', c.motorista_id)}
                aria-describedby={idJustificativa}
              />
              <span className="grid gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <strong>{c.motorista_nome ?? `Motorista ${c.motorista_id}`}</strong>
                  <Badge tone={c.confianca === 'JANELA_COMPLETA' ? 'success' : 'warning'}>
                    {LABELS_CONFIANCA_CANDIDATO[c.confianca]}
                  </Badge>
                  <span className="text-xs text-text-muted">
                    {LABELS_ORIGEM_EVIDENCIA[c.origem]} · {fmt(c.janela.inicio)} até{' '}
                    {c.janela.fim ? fmt(c.janela.fim) : 'sem encerramento registrado'}
                  </span>
                </span>
                <span id={idJustificativa} className="text-text-muted">
                  {c.justificativa}
                </span>
                {c.evidencias.length > 1 && (
                  <span className="grid gap-1 text-xs text-text-muted">
                    {c.evidencias.map((e) => (
                      <span key={`${e.origem}-${e.registro_id}`}>
                        {LABELS_ORIGEM_EVIDENCIA[e.origem]} #{e.registro_id} — {LABELS_CONFIANCA_CANDIDATO[e.confianca]} — {fmt(e.janela.inicio)} até {e.janela.fim ? fmt(e.janela.fim) : 'sem encerramento'}{e.no_limite_da_janela ? ' (limite exato)' : ''}. {e.justificativa}
                      </span>
                    ))}
                  </span>
                )}
              </span>
            </label>
          );
        })}

        <label className="flex items-start gap-2 rounded-md border border-border p-2.5 text-sm">
          <input
            type="radio"
            name={`${base}-condutor`}
            className="mt-1 h-4 w-4 accent-primary"
            checked={escolha.modo === 'manual'}
            onChange={() => escolherModo('manual')}
          />
          <span>Escolher outro motorista (decisão manual, com motivo)</span>
        </label>

        <label className="flex items-start gap-2 rounded-md border border-border p-2.5 text-sm">
          <input
            type="radio"
            name={`${base}-condutor`}
            className="mt-1 h-4 w-4 accent-primary"
            checked={escolha.modo === 'sem_vinculo'}
            onChange={() => escolherModo('sem_vinculo')}
          />
          <span>
            {motoristaAtualNome
              ? 'Remover o vínculo (com motivo)'
              : 'Registrar que o condutor não foi identificado (com motivo)'}
          </span>
        </label>
      </div>

      {escolha.modo === 'manual' && (
        <div className="mt-3">
          <Select
            label="Motorista *"
            value={escolha.motoristaManualId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => alterar({ motoristaManualId: e.target.value })}
          >
            <option value="">Selecione o motorista</option>
            {motoristas.map((m) => (
              <option key={m.id} value={m.id}>
                {m.nome}
              </option>
            ))}
          </Select>
        </div>
      )}

      {temDecisao && (
        <div className="mt-3">
          <Textarea
            id={idMotivo}
            label={exigeMotivo ? 'Motivo da decisão *' : 'Motivo da decisão (opcional)'}
            rows={2}
            maxLength={MOTIVO_MAXIMO}
            value={escolha.motivo}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) => alterar({ motivo: e.target.value })}
            aria-required={exigeMotivo}
            placeholder="Ex.: confirmado com a chefia imediata."
          />
          <Checkbox
            checked={escolha.confirmado}
            onChange={(e: ChangeEvent<HTMLInputElement>) => onChange({ ...escolha, confirmado: e.target.checked })}
            aria-describedby={pendencia ? idPendencia : undefined}
          >
            Revisei a evidência e confirmo esta decisão de vínculo.
          </Checkbox>
          {pendencia && (
            <p id={idPendencia} className="mt-1.5 text-xs text-text-muted">
              {pendencia}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}
