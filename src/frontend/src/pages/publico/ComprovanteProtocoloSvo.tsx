import { useId, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, Copy, Eye, EyeOff, Plus, ShieldAlert } from 'lucide-react';
import { Alert, Badge, Button, Card } from '../../components/ui';
import type { ComprovanteSolicitacaoExterna } from '../../services/api/solicitacaoExternaApi';

interface ComprovanteProtocoloSvoProps {
  comprovante: ComprovanteSolicitacaoExterna;
  onNovaSolicitacao: () => void;
}

function formatarRegistro(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(data);
}

type ItemCopiado = 'protocolo' | 'credencial' | 'link' | null;

/**
 * Tela de confirmação exibida somente após resposta confirmada de gravação (201/200) do servidor.
 * Mantém o segredo exclusivamente em memória desta tela (nunca em URL, localStorage ou cache).
 */
export function ComprovanteProtocoloSvo({
  comprovante,
  onNovaSolicitacao,
}: ComprovanteProtocoloSvoProps) {
  const idTitulo = useId();
  const navigate = useNavigate();
  const [mostrarSegredo, setMostrarSegredo] = useState(false);
  const [copiado, setCopiado] = useState<ItemCopiado>(null);
  const [erroCopia, setErroCopia] = useState(false);

  const linkAcompanhamento =
    typeof window !== 'undefined' ? `${window.location.origin}/acompanhar` : '/acompanhar';

  async function copiar(texto: string, tipo: Exclude<ItemCopiado, null>) {
    setErroCopia(false);
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(tipo);
    } catch {
      setErroCopia(true);
    }
  }

  const recuperado = comprovante.origem === 'recuperacao';

  return (
    <section aria-labelledby={idTitulo}>
      <Card className="p-5 sm:p-7">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          {recuperado ? (
            <Badge tone="neutral">Comprovante recuperado</Badge>
          ) : (
            <Badge tone="info">{comprovante.statusLabel}</Badge>
          )}
          <span className="text-xs text-text-muted">
            {recuperado
              ? `Emitida em ${formatarRegistro(comprovante.emitidaEm)}`
              : `Registrada em ${formatarRegistro(comprovante.registradaEm)}`}
          </span>
        </div>

        <div className="mb-5 border-b border-divider pb-4">
          <h1
            id={idTitulo}
            className="font-display text-xl font-extrabold tracking-tight text-text sm:text-2xl"
          >
            {recuperado
              ? 'Comprovante da solicitação recuperado'
              : 'Solicitação registrada com sucesso'}
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-text-muted">
            Seu chamado foi recebido e entrou na fila de triagem do SVO. O registro{' '}
            <strong className="font-semibold text-text-secondary">
              não garante saída imediata de equipe
            </strong>{' '}
            — acompanhe o andamento com os dados abaixo.
          </p>
        </div>

        <div className="flex flex-col gap-3.5">
          <Alert tone="warning" title="Guarde estes dados agora">
            <span className="inline-flex items-start gap-1.5">
              <ShieldAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                Por segurança, o segredo de acompanhamento é exibido{' '}
                <strong>apenas nesta tela</strong> e não fica salvo no navegador. Você precisará do
                protocolo e do segredo para consultar o andamento.
              </span>
            </span>
          </Alert>

          <div className="rounded-xl border border-border-strong bg-surface-alt p-3.5">
            <p className="mb-1.5 text-xs font-semibold text-text-muted">Número do protocolo</p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                data-testid="protocolo-confirmado"
                className="font-mono text-sm font-bold break-all text-text"
              >
                {comprovante.protocolo}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copiar(comprovante.protocolo, 'protocolo')}
              >
                {copiado === 'protocolo' ? (
                  <>
                    <Check size={14} aria-hidden="true" />
                    Protocolo copiado
                  </>
                ) : (
                  <>
                    <Copy size={14} aria-hidden="true" />
                    Copiar protocolo
                  </>
                )}
              </Button>
            </div>
          </div>

          <div className="rounded-xl border border-border-strong bg-surface-alt p-3.5">
            <p className="mb-1.5 text-xs font-semibold text-text-muted">
              Segredo de acompanhamento (credencial)
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                data-testid="credencial-confirmada"
                className="font-mono text-sm font-bold break-all text-text"
              >
                {mostrarSegredo ? comprovante.credencial : '••••••••••••••••••••••••••••••••'}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setMostrarSegredo((atual) => !atual)}
                >
                  {mostrarSegredo ? (
                    <>
                      <EyeOff size={14} aria-hidden="true" />
                      Ocultar
                    </>
                  ) : (
                    <>
                      <Eye size={14} aria-hidden="true" />
                      Mostrar
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void copiar(comprovante.credencial, 'credencial')}
                >
                  {copiado === 'credencial' ? (
                    <>
                      <Check size={14} aria-hidden="true" />
                      Segredo copiado
                    </>
                  ) : (
                    <>
                      <Copy size={14} aria-hidden="true" />
                      Copiar segredo
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-border-strong bg-surface-alt p-3.5">
            <p className="mb-1.5 text-xs font-semibold text-text-muted">
              Link para acompanhar sua solicitação
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link
                to="/acompanhar"
                className="font-mono text-xs font-semibold break-all text-primary underline hover:text-primary-hover"
              >
                {linkAcompanhamento}
              </Link>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copiar(linkAcompanhamento, 'link')}
              >
                {copiado === 'link' ? (
                  <>
                    <Check size={14} aria-hidden="true" />
                    Link copiado
                  </>
                ) : (
                  <>
                    <Copy size={14} aria-hidden="true" />
                    Copiar link
                  </>
                )}
              </Button>
            </div>
          </div>

          {erroCopia && (
            <p role="status" className="text-xs text-warning">
              Não foi possível copiar automaticamente. Selecione o texto e copie manualmente.
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-col gap-2.5 border-t border-divider pt-5">
          <Button
            type="button"
            variant="primary"
            className="w-full"
            onClick={() => navigate('/acompanhar')}
          >
            Ir para Acompanhar solicitação
            <ArrowRight size={16} aria-hidden="true" />
          </Button>
          <Button type="button" variant="outline" className="w-full" onClick={onNovaSolicitacao}>
            <Plus size={16} aria-hidden="true" />
            Registrar nova solicitação
          </Button>
        </div>
      </Card>
    </section>
  );
}
