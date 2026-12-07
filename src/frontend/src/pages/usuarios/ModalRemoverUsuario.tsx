import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, Modal, ModalFooter, Textarea } from '../../components/ui';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import { usuariosApi } from '../../services/api/usuariosApi';
import {
  nomeClasseDoUsuario,
  type ElegibilidadeRemocaoUsuario,
  type ResultadoRemocaoUsuario,
  type Usuario,
} from '../../types/usuario';

interface ModalRemoverUsuarioProps {
  usuario: Usuario;
  onClose: () => void;
  onRemovido: (resultado: ResultadoRemocaoUsuario) => void;
  onDesativado?: (usuario: Usuario) => void;
}

const MIN_MOTIVO = 5;
const MAX_MOTIVO = 200;

function validarMotivoRemocao(valor: string): string | null {
  const limpo = valor.trim();
  if (limpo.length < MIN_MOTIVO) {
    return `Informe um motivo com pelo menos ${MIN_MOTIVO} caracteres.`;
  }
  if (limpo.length > MAX_MOTIVO) {
    return `O motivo da remoção deve ter no máximo ${MAX_MOTIVO} caracteres.`;
  }
  if (/[\u0000-\u001f\u007f]/.test(limpo)) {
    return 'O motivo da remoção contém caracteres inválidos.';
  }
  return null;
}

export function ModalRemoverUsuario({
  usuario,
  onClose,
  onRemovido,
  onDesativado,
}: ModalRemoverUsuarioProps) {
  const [elegibilidade, setElegibilidade] = useState<ElegibilidadeRemocaoUsuario | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [motivo, setMotivo] = useState('');
  const [confirmado, setConfirmado] = useState(false);
  const [erroEnvio, setErroEnvio] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const envioAtivo = useRef(false);
  const consultaRef = useRef(0);
  const contextoRef = useRef(0);
  useLayoutEffect(() => () => { ++contextoRef.current; }, []);


  const carregarElegibilidade = useCallback(async () => {
    const consulta = ++consultaRef.current;
    setCarregando(true);
    setErroCarga(null);
    setConfirmado(false);
    try {
      const dados = await usuariosApi.avaliarElegibilidadeRemocao(usuario.id);
      if (consulta !== consultaRef.current) return;
      setElegibilidade(dados);
    } catch (err) {
      if (consulta !== consultaRef.current) return;
      setElegibilidade(null);
      setErroCarga(mensagemDeErro(err));
    } finally {
      if (consulta === consultaRef.current) {
        setCarregando(false);
      }
    }
  }, [usuario.id]);

  useEffect(() => {
    void carregarElegibilidade();
    return () => {
      ++consultaRef.current;
    };
  }, [carregarElegibilidade]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envioAtivo.current || carregando || !elegibilidade?.pode_remover || elegibilidade.usuario_id !== usuario.id) return;
    setErroEnvio(null);

    const erroMotivo = validarMotivoRemocao(motivo);
    if (erroMotivo) {
      setErroEnvio(erroMotivo);
      return;
    }
    if (!confirmado) {
      setErroEnvio('Marque a confirmação explícita para prosseguir com a remoção definitiva.');
      return;
    }

    const estrategia =
      elegibilidade.estrategia_permitida === 'EXCLUSAO_FISICA'
        ? 'EXCLUSAO_FISICA'
        : 'ARQUIVAMENTO_DEFINITIVO';

    const contexto = contextoRef.current;
    envioAtivo.current = true;
    setEnviando(true);
    try {
      const resultado = await usuariosApi.remover(usuario.id, {
        motivo: motivo.trim(),
        estrategia,
      });
      if (contexto === contextoRef.current) onRemovido(resultado);
    } catch (err) {
      if (contexto !== contextoRef.current) return;
      setErroEnvio(mensagemDeErro(err));
      if (err instanceof ApiError && [403, 404, 409].includes(err.status)) {
        void carregarElegibilidade();
      }
    } finally {
      if (contexto === contextoRef.current) {
        envioAtivo.current = false;
        setEnviando(false);
      }
    }
  };

  const handleDesativarAlternativa = async () => {
    if (!onDesativado || envioAtivo.current || carregando || !elegibilidade?.pode_remover) return;
    const contexto = contextoRef.current;
    envioAtivo.current = true;
    setEnviando(true);
    try {
      await usuariosApi.atualizar(usuario.id, { ativo: false });
      if (contexto === contextoRef.current) onDesativado(usuario);
    } catch (err) {
      if (contexto === contextoRef.current) setErroEnvio(mensagemDeErro(err));
    } finally {
      if (contexto === contextoRef.current) {
        envioAtivo.current = false;
        setEnviando(false);
      }
    }
  };

  const estrategia = elegibilidade?.estrategia_permitida;
  const podeDesativarReversivel = usuario.ativo && Boolean(onDesativado) && elegibilidade?.pode_remover;

  return (
    <Modal
      title="Remover Usuário com Segurança"
      onClose={() => {
        if (!envioAtivo.current) onClose();
      }}
      bloquearFechamento={enviando}
    >
      <form onSubmit={handleSubmit}>
        <span role="status" className="sr-only">
          {carregando ? 'Verificando vínculos do usuário.' : enviando ? 'Processando remoção do usuário.' : ''}
        </span>

        <div className="mb-4 rounded-md border border-border bg-surface-alt px-4 py-3">
          <div className="text-[0.8125rem] font-semibold text-text">
            {usuario.nome} <span className="font-normal text-text-muted">(#{usuario.id})</span>
          </div>
          <div className="mt-0.5 text-xs text-text-muted">
            {usuario.email} • Classe: {nomeClasseDoUsuario(usuario)}
          </div>
        </div>

        {carregando ? (
          <p className="py-4 text-sm text-text-muted">
            Verificando vínculos operacionais, histórico e auditoria do usuário...
          </p>
        ) : erroCarga ? (
          <Alert tone="danger" className="mb-4">
            <p>{erroCarga}</p>
            <div className="mt-2">
              <Button type="button" size="sm" variant="outline" onClick={() => void carregarElegibilidade()}>
                Tentar novamente
              </Button>
            </div>
          </Alert>
        ) : elegibilidade && !elegibilidade.pode_remover ? (
          <div className="mb-4 grid gap-3">
            <Alert tone="danger" title="Remoção bloqueada">
              <p className="mb-2">Esta conta não pode ser removida no momento pelos seguintes motivos:</p>
              <ul className="list-disc space-y-1 pl-5 text-xs">
                {elegibilidade.bloqueios.map((b) => (
                  <li key={b.codigo}>{b.mensagem}</li>
                ))}
              </ul>
            </Alert>
            {podeDesativarReversivel && (
              <div className="rounded-md border border-border bg-surface-alt p-3 text-xs text-text-strong">
                <p>
                  Se precisar suspender o acesso imediatamente sem apagar vínculos, utilize a{' '}
                  <strong>desativação reversível</strong>.
                </p>
                <div className="mt-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={enviando}
                    onClick={() => void handleDesativarAlternativa()}
                  >
                    Desativar conta (reversível)
                  </Button>
                </div>
              </div>
            )}
          </div>
        ) : elegibilidade ? (
          <div className="mb-4 grid gap-3">
            {estrategia === 'EXCLUSAO_FISICA' ? (
              <Alert tone="warning" title="Exclusão física definitiva">
                Esta conta não possui vínculos operacionais, histórico nem registros de auditoria associados. Ao
                confirmar, o registro será excluído definitivamente, sessões e notificações push serão revogadas e a
                ação será registrada na auditoria administrativa.
              </Alert>
            ) : (
              <Alert tone="warning" title="Exclusão física protegida — Arquivamento definitivo seguro">
                <p>
                  Esta conta possui registros que precisam ser preservados e <strong>não será apagada fisicamente</strong>:
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
                  {elegibilidade.dependencias_historicas.map((dep) => (
                    <li key={dep.categoria}>{dep.descricao}</li>
                  ))}
                </ul>
                <p className="mt-2 text-xs">
                  Ao confirmar o <strong>arquivamento definitivo</strong>, a conta sai da listagem padrão (permanecendo
                  rastreável no filtro <em>Arquivados / Removidos</em>), o login e a reativação são bloqueados de forma
                  irreversível, sessões ativas e inscrições push são revogadas e o e-mail é liberado para novos
                  cadastros sem misturar identidades históricas.
                </p>
              </Alert>
            )}

            {podeDesativarReversivel && (
              <p className="text-xs text-text-muted">
                Precisa apenas suspender o acesso temporariamente?{' '}
                <button
                  type="button"
                  disabled={enviando}
                  onClick={() => void handleDesativarAlternativa()}
                  className="font-semibold text-primary underline hover:text-primary-hover"
                >
                  Use a desativação reversível
                </button>
                .
              </p>
            )}

            <Textarea
              id="motivo-remocao-usuario"
              label={`Motivo da remoção * (${MIN_MOTIVO} a ${MAX_MOTIVO} caracteres)`}
              value={motivo}
              onChange={(e) => {
                setMotivo(e.target.value);
                if (erroEnvio) setErroEnvio(null);
              }}
              placeholder="Informe a justificativa administrativa, sem dados pessoais sensíveis."
              maxLength={MAX_MOTIVO}
              rows={3}
              disabled={enviando}
              required
            />

            <label className="flex items-start gap-2 rounded-md border border-danger/25 bg-danger-soft p-3 text-xs text-danger-strong">
              <input
                type="checkbox"
                checked={confirmado}
                onChange={(e) => {
                  setConfirmado(e.target.checked);
                  if (erroEnvio) setErroEnvio(null);
                }}
                disabled={enviando}
                className="mt-0.5"
              />
              <span>
                {estrategia === 'EXCLUSAO_FISICA'
                  ? 'Confirmo a exclusão física definitiva desta conta sem vínculos. Entendo que esta ação é irreversível.'
                  : 'Confirmo o arquivamento definitivo desta conta com preservação de histórico e auditoria. Entendo que ela não poderá ser reativada.'}
              </span>
            </label>
          </div>
        ) : null}

        {erroEnvio && (
          <Alert tone="danger" className="mb-4">
            {erroEnvio}
          </Alert>
        )}

        <ModalFooter>
          <Button variant="ghost" type="button" onClick={onClose} disabled={enviando}>
            Cancelar
          </Button>
          {elegibilidade?.pode_remover && (
            <Button variant="danger" type="submit" disabled={enviando || carregando}>
              {enviando
                ? 'Processando...'
                : estrategia === 'EXCLUSAO_FISICA'
                  ? 'Confirmar exclusão definitiva'
                  : 'Confirmar arquivamento definitivo'}
            </Button>
          )}
        </ModalFooter>
      </form>
    </Modal>
  );
}
