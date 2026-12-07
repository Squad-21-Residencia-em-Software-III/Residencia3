import { useMemo, useState } from 'react';
import { AlertTriangle, Lock, ShieldAlert } from 'lucide-react';
import { Badge, Button, SearchInput } from '../../components/ui';
import type {
  AlcanceRBAC,
  ConcessaoInput,
  OperacaoRBAC,
  PermissaoCatalogo,
} from '../../types/classesAcesso';
import {
  agruparCatalogoPorModulo,
  chaveConcessaoOperacao,
  LABELS_ALCANCE,
  LABELS_MOTIVO_INDISPONIVEL,
  LABELS_OPERACAO,
} from './catalogoLabels';

interface MatrizCapacidadesProps {
  catalogo: PermissaoCatalogo[];
  selecionadas: ConcessaoInput[];
  onChange: (novas: ConcessaoInput[]) => void;
  somenteLeitura?: boolean;
}

const ORDEM_ALCANCE_PADRAO: AlcanceRBAC[] = ['OPERACAO', 'UNIDADES', 'GLOBAL', 'PROPRIO', 'VINCULADO'];

function escolherAlcancePadrao(alcances: AlcanceRBAC[]): AlcanceRBAC {
  for (const preferido of ORDEM_ALCANCE_PADRAO) {
    if (alcances.includes(preferido)) return preferido;
  }
  return alcances[0];
}

export function MatrizCapacidades({
  catalogo,
  selecionadas,
  onChange,
  somenteLeitura = false,
}: MatrizCapacidadesProps) {
  const [busca, setBusca] = useState('');
  const [moduloFiltro, setModuloFiltro] = useState<string>('TODOS');

  const grupos = useMemo(() => agruparCatalogoPorModulo(catalogo), [catalogo]);

  const selecionadasPorOp = useMemo(() => {
    const mapa = new Map<string, ConcessaoInput>();
    for (const c of selecionadas) {
      mapa.set(chaveConcessaoOperacao(c), c);
    }
    return mapa;
  }, [selecionadas]);

  const gruposFiltrados = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return grupos
      .filter((g) => moduloFiltro === 'TODOS' || g.modulo === moduloFiltro)
      .map((g) => ({
        ...g,
        itens: termo
          ? g.itens.filter(
              (item) =>
                item.nome.toLowerCase().includes(termo) ||
                item.descricao.toLowerCase().includes(termo) ||
                item.codigo.toLowerCase().includes(termo) ||
                g.titulo.toLowerCase().includes(termo),
            )
          : g.itens,
      }))
      .filter((g) => g.itens.length > 0);
  }, [grupos, busca, moduloFiltro]);

  const alternarOperacao = (
    permissao: PermissaoCatalogo,
    operacao: OperacaoRBAC,
    alcancesElegiveis: AlcanceRBAC[],
  ) => {
    if (somenteLeitura || alcancesElegiveis.length === 0) return;
    const chaveOp = `${permissao.codigo}|${operacao}`;
    if (selecionadasPorOp.has(chaveOp)) {
      onChange(selecionadas.filter((c) => chaveConcessaoOperacao(c) !== chaveOp));
    } else {
      onChange([
        ...selecionadas,
        {
          codigo: permissao.codigo,
          operacao,
          alcance: escolherAlcancePadrao(alcancesElegiveis),
        },
      ]);
    }
  };

  const alterarAlcance = (
    codigo: string,
    operacao: OperacaoRBAC,
    novoAlcance: AlcanceRBAC,
  ) => {
    if (somenteLeitura) return;
    const chaveOp = `${codigo}|${operacao}`;
    onChange(
      selecionadas.map((c) =>
        chaveConcessaoOperacao(c) === chaveOp ? { ...c, alcance: novoAlcance } : c,
      ),
    );
  };

  // D55: seleção em massa inclui exclusivamente capacidades e escopos elegíveis dentro da autoridade.
  const selecionarElegiveisDoModulo = (itens: PermissaoCatalogo[]) => {
    if (somenteLeitura) return;
    const mapa = new Map<string, ConcessaoInput>();
    for (const c of selecionadas) mapa.set(chaveConcessaoOperacao(c), c);
    for (const p of itens) {
      if (p.reservada || p.bloqueada) continue;
      const porOp = new Map<OperacaoRBAC, AlcanceRBAC[]>();
      for (const e of p.escopos) {
        if (!e.elegivel) continue;
        const lista = porOp.get(e.operacao) ?? [];
        lista.push(e.alcance);
        porOp.set(e.operacao, lista);
      }
      for (const [operacao, alcances] of porOp.entries()) {
        const chaveOp = `${p.codigo}|${operacao}`;
        if (!mapa.has(chaveOp)) {
          mapa.set(chaveOp, {
            codigo: p.codigo,
            operacao,
            alcance: escolherAlcancePadrao(alcances),
          });
        }
      }
    }
    onChange([...mapa.values()]);
  };

  const limparModulo = (itens: PermissaoCatalogo[]) => {
    if (somenteLeitura) return;
    const codigosModulo = new Set(itens.map((i) => i.codigo));
    onChange(selecionadas.filter((c) => !codigosModulo.has(c.codigo)));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[14rem] flex-1">
          <SearchInput
            value={busca}
            onChange={setBusca}
            placeholder="Filtrar capacidades por módulo, nome ou código..."
          />
        </div>
        <select
          aria-label="Filtrar por módulo"
          value={moduloFiltro}
          onChange={(e) => setModuloFiltro(e.target.value)}
          className="h-9 rounded-lg border border-border-strong bg-surface px-3 text-sm text-text focus:border-primary focus:outline-none"
        >
          <option value="TODOS">Todos os módulos ({grupos.length})</option>
          {grupos.map((g) => (
            <option key={g.modulo} value={g.modulo}>
              {g.titulo}
            </option>
          ))}
        </select>
        <Badge tone="info">{selecionadas.length} concessões selecionadas</Badge>
      </div>

      {gruposFiltrados.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface-alt p-6 text-center text-sm text-text-muted">
          Nenhuma capacidade encontrada para o filtro informado.
        </div>
      ) : (
        <div className="space-y-4">
          {gruposFiltrados.map((grupo) => {
            const totalModulo = selecionadas.filter((c) =>
              grupo.itens.some((i) => i.codigo === c.codigo),
            ).length;
            const possuiElegivel = grupo.itens.some(
              (p) => !p.reservada && !p.bloqueada && p.escopos.some((e) => e.elegivel),
            );
            return (
              <section
                key={grupo.modulo}
                aria-label={`Módulo ${grupo.titulo}`}
                className="rounded-xl border border-border bg-surface"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-alt/60 px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="m-0 text-sm font-bold text-text-strong">{grupo.titulo}</h4>
                    <Badge tone={totalModulo > 0 ? 'info' : 'neutral'}>
                      {totalModulo} ativa{totalModulo === 1 ? '' : 's'}
                    </Badge>
                  </div>
                  {!somenteLeitura && possuiElegivel && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => selecionarElegiveisDoModulo(grupo.itens)}
                      >
                        Selecionar elegíveis
                      </Button>
                      {totalModulo > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => limparModulo(grupo.itens)}
                        >
                          Limpar módulo
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                <div className="divide-y divide-border/70">
                  {grupo.itens.map((permissao) => {
                    const operacoesAgrupadas = new Map<
                      OperacaoRBAC,
                      Array<{ alcance: AlcanceRBAC; elegivel: boolean; motivo?: string }>
                    >();
                    for (const escopo of permissao.escopos) {
                      const lista = operacoesAgrupadas.get(escopo.operacao) ?? [];
                      lista.push(escopo);
                      operacoesAgrupadas.set(escopo.operacao, lista);
                    }

                    const bloqueadaOuReservada = permissao.reservada || permissao.bloqueada;

                    return (
                      <div key={permissao.codigo} className="px-4 py-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-text-strong">
                                {permissao.nome}
                              </span>
                              <code className="rounded bg-surface-alt px-1.5 py-0.5 text-[0.6875rem] text-text-muted">
                                {permissao.codigo}
                              </code>
                              {permissao.sensivel && (
                                <Badge tone="warning">
                                  <ShieldAlert size={11} className="mr-1 inline" aria-hidden="true" />
                                  Sensível
                                </Badge>
                              )}
                              {permissao.reservada && (
                                <Badge tone="purple">
                                  <Lock size={11} className="mr-1 inline" aria-hidden="true" />
                                  Reservada
                                </Badge>
                              )}
                              {permissao.bloqueada && (
                                <Badge tone="neutral">Reservada / Indisponível</Badge>
                              )}
                            </div>
                            <p className="mt-0.5 mb-0 text-xs text-text-muted">
                              {permissao.descricao}
                            </p>
                            {permissao.sensivel && permissao.aviso && (
                              <p className="mt-1 mb-0 flex items-start gap-1.5 text-[0.75rem] text-amber-800 dark:text-amber-300">
                                <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                                <span>{permissao.aviso}</span>
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="mt-2.5 flex flex-wrap gap-2">
                          {[...operacoesAgrupadas.entries()].map(([operacao, escoposOp]) => {
                            const elegiveis = escoposOp
                              .filter((e) => e.elegivel)
                              .map((e) => e.alcance);
                            const chaveOp = `${permissao.codigo}|${operacao}`;
                            const ativa = selecionadasPorOp.get(chaveOp);
                            const desabilitado =
                              somenteLeitura || bloqueadaOuReservada || elegiveis.length === 0;
                            const motivoInabilitado =
                              !ativa && desabilitado && !somenteLeitura
                                ? escoposOp.find((e) => e.motivo)?.motivo
                                : undefined;

                            return (
                              <div
                                key={chaveOp}
                                className={`flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                                  ativa
                                    ? 'border-primary/50 bg-primary/5 text-text-strong'
                                    : 'border-border bg-surface-alt/40 text-text-muted'
                                }`}
                                title={
                                  motivoInabilitado
                                    ? LABELS_MOTIVO_INDISPONIVEL[motivoInabilitado] ??
                                      motivoInabilitado
                                    : undefined
                                }
                              >
                                <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(ativa)}
                                    disabled={desabilitado}
                                    onChange={() =>
                                      alternarOperacao(permissao, operacao, elegiveis)
                                    }
                                    className="h-3.5 w-3.5 rounded border-border-strong text-primary accent-primary"
                                  />
                                  <span>{LABELS_OPERACAO[operacao]}</span>
                                </label>

                                {ativa && (
                                  <select
                                    aria-label={`Alcance de ${permissao.nome} em ${LABELS_OPERACAO[operacao]}`}
                                    value={ativa.alcance}
                                    disabled={somenteLeitura || elegiveis.length <= 1}
                                    onChange={(e) =>
                                      alterarAlcance(
                                        permissao.codigo,
                                        operacao,
                                        e.target.value as AlcanceRBAC,
                                      )
                                    }
                                    className="rounded border border-border-strong bg-surface px-1.5 py-0.5 text-[0.75rem] text-text focus:border-primary focus:outline-none disabled:opacity-75"
                                  >
                                    {(somenteLeitura
                                      ? escoposOp.map((e) => e.alcance)
                                      : elegiveis.includes(ativa.alcance)
                                        ? elegiveis
                                        : [ativa.alcance, ...elegiveis]
                                    ).map((alcance) => (
                                      <option key={alcance} value={alcance}>
                                        {LABELS_ALCANCE[alcance]}
                                      </option>
                                    ))}
                                  </select>
                                )}

                                {!ativa && motivoInabilitado && (
                                  <span className="text-[0.6875rem] text-text-muted">
                                    ({LABELS_MOTIVO_INDISPONIVEL[motivoInabilitado] ?? 'Indisponível'})
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
