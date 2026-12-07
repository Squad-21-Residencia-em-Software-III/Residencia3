import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertTriangle, Lock, ShieldCheck } from 'lucide-react';
import { Alert, Badge, Button, Input, Modal, Textarea } from '../../components/ui';
import { classesAcessoApi } from '../../services/api/classesAcessoApi';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import type {
  ClasseAcessoDetalhe,
  ConcessaoInput,
  PermissaoCatalogo,
} from '../../types/classesAcesso';
import {
  badgeEstadoClasse,
  calcularDiffConcessoes,
  LABELS_ALCANCE,
  LABELS_ESTADO_CLASSE,
  LABELS_OPERACAO,
} from './catalogoLabels';
import { MatrizCapacidades } from './MatrizCapacidades';

export type ModoModalClasse = 'criar' | 'editar' | 'visualizar' | 'renomear';

interface ModalClasseAcessoProps {
  modo: ModoModalClasse;
  classeId?: number | null;
  catalogo: PermissaoCatalogo[];
  onClose: () => void;
  onSalvo: (mensagem: string, classe?: ClasseAcessoDetalhe) => void;
}

export function ModalClasseAcesso({
  modo,
  classeId,
  catalogo,
  onClose,
  onSalvo,
}: ModalClasseAcessoProps) {
  const [carregando, setCarregando] = useState(modo !== 'criar');
  const [detalhe, setDetalhe] = useState<ClasseAcessoDetalhe | null>(null);
  const [nome, setNome] = useState('');
  const [descricao, setDescricao] = useState('');
  const [selecionadas, setSelecionadas] = useState<ConcessaoInput[]>([]);
  const [confirmandoCritico, setConfirmandoCritico] = useState(false);
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const envioAtivo = useRef(false);

  const fechar = () => {
    if (!envioAtivo.current) onClose();
  };

  useEffect(() => {
    if (modo === 'criar' || !classeId) {
      setCarregando(false);
      return;
    }
    const controller = new AbortController();
    let cancelado = false;
    setCarregando(true);
    setErro('');
    void classesAcessoApi
      .buscar(classeId, controller.signal)
      .then(({ classe }) => {
        if (cancelado) return;
        setDetalhe(classe);
        setNome(classe.nome);
        setDescricao(classe.descricao);
        setSelecionadas(
          classe.concessoes
            .filter((c) => !c.codigo.startsWith('classes.'))
            .map(({ codigo, operacao, alcance }) => ({ codigo, operacao, alcance })),
        );
      })
      .catch((err) => {
        if (cancelado) return;
        setErro(mensagemDeErro(err));
      })
      .finally(() => {
        if (!cancelado) setCarregando(false);
      });

    return () => {
      cancelado = true;
      controller.abort();
    };
  }, [modo, classeId]);

  const concessoesIniciais = useMemo<ConcessaoInput[]>(() => {
    if (!detalhe) return [];
    return detalhe.concessoes
      .filter((c) => !c.codigo.startsWith('classes.'))
      .map(({ codigo, operacao, alcance }) => ({ codigo, operacao, alcance }));
  }, [detalhe]);

  const diff = useMemo(
    () => calcularDiffConcessoes(concessoesIniciais, selecionadas),
    [concessoesIniciais, selecionadas],
  );

  const permissoesMudaram = diff.adicionadas.length > 0 || diff.removidas.length > 0;
  const somenteLeitura = modo === 'visualizar' || modo === 'renomear' || Boolean(detalhe?.protegida);
  const nomePermissaoPorCodigo = useMemo(
    () => new Map(catalogo.map((p) => [p.codigo, p.nome])),
    [catalogo],
  );

  const delegacoesAtuais = useMemo(
    () => (detalhe?.concessoes ?? []).filter((c) => c.codigo.startsWith('classes.')),
    [detalhe],
  );

  const executarSalvamento = async () => {
    if (envioAtivo.current) return;
    setErro('');
    const nomeTrim = nome.trim();
    if (!nomeTrim) {
      setErro('O nome da classe é obrigatório.');
      return;
    }

    try {
      envioAtivo.current = true;
      setSalvando(true);

      if (modo === 'criar') {
        const { classe } = await classesAcessoApi.criar({
          nome: nomeTrim,
          descricao: descricao.trim(),
          concessoes: selecionadas,
        });
        onSalvo(`Classe "${classe.nome}" criada com ${classe.concessoes.length} concessões.`, classe);
        onClose();
        return;
      }

      if (!detalhe) return;

      if (detalhe.protegida || modo === 'renomear') {
        const { classe } = await classesAcessoApi.atualizar(detalhe.id, { nome: nomeTrim });
        onSalvo(`Nome de apresentação atualizado para "${classe.nome}".`, classe);
        onClose();
        return;
      }

      const payload: {
        nome?: string;
        descricao?: string;
        concessoes?: ConcessaoInput[];
        versaoEsperada?: number;
      } = {};
      if (nomeTrim !== detalhe.nome) payload.nome = nomeTrim;
      if (descricao.trim() !== detalhe.descricao) payload.descricao = descricao.trim();
      if (permissoesMudaram) {
        payload.concessoes = selecionadas;
        payload.versaoEsperada = detalhe.versao_permissoes;
      }
      if (Object.keys(payload).length === 0) {
        onClose();
        return;
      }

      const resultado = await classesAcessoApi.atualizar(detalhe.id, payload);
      const avisoSessoes =
        resultado.sessoes_revogadas > 0
          ? ` ${resultado.sessoes_revogadas} conta${resultado.sessoes_revogadas === 1 ? '' : 's'} teve as sessões revogadas imediatamente (D50).`
          : '';
      onSalvo(`Classe "${resultado.classe.nome}" atualizada com sucesso.${avisoSessoes}`, resultado.classe);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.codigo === 'VERSAO_DESATUALIZADA') {
        setErro(
          'Esta classe foi modificada por outra operação simultânea. Feche e abra novamente para revisar a versão mais recente antes de salvar.',
        );
      } else {
        setErro(mensagemDeErro(err));
      }
      setConfirmandoCritico(false);
    } finally {
      envioAtivo.current = false;
      setSalvando(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (modo === 'visualizar') {
      onClose();
      return;
    }
    if (!nome.trim()) {
      setErro('O nome da classe é obrigatório.');
      return;
    }
    // D56 / D57: confirmar explicitamente alterações efetivas de permissões (revogação/ampliação)
    if (modo === 'editar' && !detalhe?.protegida && permissoesMudaram && !confirmandoCritico) {
      setErro('');
      setConfirmandoCritico(true);
      return;
    }
    void executarSalvamento();
  };

  const titulo =
    modo === 'criar'
      ? 'Nova Classe de Usuário'
      : modo === 'renomear' || detalhe?.protegida
        ? 'Classe Administrador Original (Protegida)'
        : modo === 'editar'
          ? `Editar Classe: ${detalhe?.nome ?? ''}`
          : `Detalhes da Classe: ${detalhe?.nome ?? ''}`;

  return (
    <Modal
      title={titulo}
      onClose={fechar}
      maxWidth="58rem"
      hideFooter
      bloquearFechamento={salvando}
      fecharComEscape={false}
    >
      {carregando ? (
        <div className="py-10 text-center text-sm text-text-muted">
          Carregando detalhes da classe...
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          {erro && <Alert tone="danger">{erro}</Alert>}

          {detalhe && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-alt/60 px-3.5 py-2.5 text-xs">
              <Badge tone={badgeEstadoClasse(detalhe.estado)}>
                {LABELS_ESTADO_CLASSE[detalhe.estado]}
              </Badge>
              {detalhe.protegida && (
                <Badge tone="purple">
                  <Lock size={11} className="mr-1 inline" aria-hidden="true" />
                  Administrador original (protegida)
                </Badge>
              )}
              {detalhe.personalizada ? (
                <Badge tone="info">Personalizada</Badge>
              ) : (
                <Badge tone="neutral">Classe padrão ({detalhe.codigo_legado})</Badge>
              )}
              <span className="text-text-muted">
                Versão de permissões: <strong className="text-text-strong">v{detalhe.versao_permissoes}</strong>
              </span>
              <span className="text-text-muted">
                Contas vinculadas: <strong className="text-text-strong">{detalhe.usuarios_vinculados}</strong>
              </span>
            </div>
          )}

          {detalhe?.protegida && (
            <Alert tone="info">
              Por segurança (D26), a classe <strong>Administrador original</strong> é imutável em
              suas permissões, não pode ser desativada nem arquivada e permite somente renomear seu
              nome de apresentação.
            </Alert>
          )}

          {modo === 'criar' && (
            <Alert tone="info">
              Novas classes iniciam <strong>sem permissões</strong> (negação por padrão — D10).
              Selecione abaixo exatamente as capacidades e escopos desejados.
            </Alert>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <Input
              label="Nome da Classe *"
              placeholder="Ex: Gestor Integrado ADM + SVO"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              disabled={modo === 'visualizar'}
              maxLength={100}
              required
            />
            <Textarea
              label="Descrição"
              placeholder="Finalidade institucional e escopo de atuação desta classe"
              value={descricao}
              onChange={(e) => setDescricao(e.target.value)}
              disabled={somenteLeitura}
              maxLength={1000}
              rows={2}
            />
          </div>

          {delegacoesAtuais.length > 0 && (
            <div className="rounded-lg border border-purple-200 bg-purple-50/70 p-3 text-xs text-purple-900 dark:border-purple-900/50 dark:bg-purple-950/30 dark:text-purple-200">
              <div className="mb-1 flex items-center gap-1.5 font-semibold">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>Capacidades administrativas delegadas ({delegacoesAtuais.length})</span>
              </div>
              <p className="m-0">
                {delegacoesAtuais.map((d) => d.codigo).join(', ')} — gerenciadas exclusivamente na
                ação <strong>Delegação</strong>.
              </p>
            </div>
          )}

          {confirmandoCritico ? (
            <div className="space-y-4 rounded-xl border border-amber-300 bg-amber-50/70 p-4 dark:border-amber-800 dark:bg-amber-950/30">
              <div className="flex items-start gap-2.5">
                <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
                <div className="space-y-1 text-sm">
                  <h4 className="m-0 font-bold text-amber-950 dark:text-amber-100">
                    Confirmar alteração efetiva de permissões (D50 / D56 / D57)
                  </h4>
                  <p className="m-0 text-xs text-amber-900 dark:text-amber-200">
                    {detalhe && detalhe.usuarios_vinculados > 0 ? (
                      <>
                        Esta classe possui{' '}
                        <strong>
                          {detalhe.usuarios_vinculados} conta
                          {detalhe.usuarios_vinculados === 1 ? '' : 's'} vinculada
                          {detalhe.usuarios_vinculados === 1 ? '' : 's'}
                        </strong>
                        . Ao confirmar, os tokens de acesso e renovação das contas afetadas serão{' '}
                        <strong>revogados imediatamente</strong>, exigindo novo login com as novas
                        permissões.
                      </>
                    ) : (
                      <>
                        Nenhuma conta está vinculada a esta classe no momento. Revise o resumo das
                        alterações antes de confirmar.
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-emerald-200 bg-white/90 p-3 dark:border-emerald-900 dark:bg-surface">
                  <div className="mb-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                    Capacidades adicionadas ({diff.adicionadas.length})
                  </div>
                  {diff.adicionadas.length === 0 ? (
                    <p className="m-0 text-xs text-text-muted">Nenhuma adição.</p>
                  ) : (
                    <ul className="m-0 max-h-40 space-y-1 overflow-y-auto pl-4 text-xs text-text">
                      {diff.adicionadas.map((c) => (
                        <li key={`${c.codigo}|${c.operacao}|${c.alcance}`}>
                          <strong>{nomePermissaoPorCodigo.get(c.codigo) ?? c.codigo}</strong> —{' '}
                          {LABELS_OPERACAO[c.operacao]} ({LABELS_ALCANCE[c.alcance]})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-lg border border-rose-200 bg-white/90 p-3 dark:border-rose-900 dark:bg-surface">
                  <div className="mb-1.5 text-xs font-bold text-rose-800 dark:text-rose-300">
                    Capacidades removidas ({diff.removidas.length})
                  </div>
                  {diff.removidas.length === 0 ? (
                    <p className="m-0 text-xs text-text-muted">Nenhuma remoção.</p>
                  ) : (
                    <ul className="m-0 max-h-40 space-y-1 overflow-y-auto pl-4 text-xs text-text">
                      {diff.removidas.map((c) => (
                        <li key={`${c.codigo}|${c.operacao}|${c.alcance}`}>
                          <strong>{nomePermissaoPorCodigo.get(c.codigo) ?? c.codigo}</strong> —{' '}
                          {LABELS_OPERACAO[c.operacao]} ({LABELS_ALCANCE[c.alcance]})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={salvando}
                  onClick={() => setConfirmandoCritico(false)}
                >
                  Voltar e revisar
                </Button>
                <Button type="submit" disabled={salvando}>
                  {salvando ? 'Aplicando alterações...' : 'Confirmar e salvar permissões'}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="max-h-[52vh] overflow-y-auto pr-1">
                <MatrizCapacidades
                  catalogo={catalogo}
                  selecionadas={selecionadas}
                  onChange={setSelecionadas}
                  somenteLeitura={somenteLeitura}
                />
              </div>

              {modo === 'editar' && !detalhe?.protegida && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-alt/50 px-3.5 py-2 text-xs text-text-muted">
                  {permissoesMudaram ? (
                    <span>
                      Resumo pendente:{' '}
                      <strong className="text-emerald-700 dark:text-emerald-400">
                        +{diff.adicionadas.length} adicionada{diff.adicionadas.length === 1 ? '' : 's'}
                      </strong>{' '}
                      /{' '}
                      <strong className="text-rose-700 dark:text-rose-400">
                        -{diff.removidas.length} removida{diff.removidas.length === 1 ? '' : 's'}
                      </strong>
                      {detalhe && detalhe.usuarios_vinculados > 0
                        ? ` • ${detalhe.usuarios_vinculados} conta(s) terão sessões revogadas (D50)`
                        : ''}
                    </span>
                  ) : (
                    <span>
                      Alterações somente em nome ou descrição não revogam sessões ativas (D50).
                    </span>
                  )}
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
                <Button type="button" variant="outline" onClick={fechar} disabled={salvando}>
                  {modo === 'visualizar' ? 'Fechar' : 'Cancelar'}
                </Button>
                {modo !== 'visualizar' && (
                  <Button type="submit" disabled={salvando}>
                    {salvando
                      ? 'Salvando...'
                      : modo === 'criar'
                        ? 'Criar classe'
                        : detalhe?.protegida || modo === 'renomear'
                          ? 'Salvar nome'
                          : permissoesMudaram
                            ? 'Revisar e confirmar'
                            : 'Salvar alterações'}
                  </Button>
                )}
              </div>
            </>
          )}
        </form>
      )}
    </Modal>
  );
}
