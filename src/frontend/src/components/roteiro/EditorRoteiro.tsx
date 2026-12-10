import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, MapPin, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { cn } from '../../utils/cn';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { SeletorLocalMapa } from '../mapas/SeletorLocalMapa';
import { textoPreviaRota, usePreviaRota, type EstadoPreviaRota } from '../../hooks/usePreviaRota';
import { recursoAtivo } from '../../config/recursosBackend';
import type { CoordenadaMapa, OperacaoMapa, RespostaRotaMapa } from '../../types/mapa';
import {
  MAXIMO_PARADAS,
  moverParada,
  novaParada,
  pontosDoRoteiro,
  paradaDecidida,
  podeRemoverParada,
  type LocalRoteiro,
  type ProblemaRoteiro,
  type RoteiroEditavel,
} from '../../utils/roteiroAdministrativo';

// Editor de roteiro com várias paradas (SCRUM-282). Só monta o roteiro e mostra a prévia da distância;
// quem usa decide quando enviar (SCRUM-281) e liga a tela pela chave `multiplasParadas`.

export const editorParadasDisponivel = () => recursoAtivo('multiplasParadas');

export { ATRASO_PREVIA_MS } from '../../hooks/usePreviaRota';

export interface EditorRoteiroProps {
  roteiro: RoteiroEditavel;
  onChange: (roteiro: RoteiroEditavel) => void;
  operacao?: OperacaoMapa;
  /** Identifica o registro/versionamento atual e invalida seletores antigos. */
  chaveRegistro?: string | number;
  /** Ids das paradas realizadas ou não realizadas. A posição e o local são históricos (Q17). */
  paradasDecididas?: ReadonlySet<number>;
  /** O consumidor pode exibir o visualizador compartilhado com a geometria já calculada. */
  renderizarMapa?: (roteiro: RoteiroEditavel, rota: RespostaRotaMapa | null) => ReactNode;
  /** Problemas de `validarRoteiro`, mostrados só depois de tentar enviar. */
  problemas?: ProblemaRoteiro[];
  desabilitado?: boolean;
  /** Viagem iniciada ou parada decidida: a origem é histórica e não pode mudar (o servidor confere). */
  origemTravada?: boolean;
  /** `timeline`: layout conectado estilo logística/Uber com seletores compactos. */
  variante?: 'padrao' | 'timeline';
}

const SEM_PARADAS_DECIDIDAS = new Set<number>();

export function EditorRoteiro({
  roteiro,
  onChange,
  operacao = 'ADM',
  chaveRegistro,
  paradasDecididas = SEM_PARADAS_DECIDIDAS,
  renderizarMapa,
  problemas = [],
  desabilitado = false,
  origemTravada = false,
  variante = 'padrao',
}: EditorRoteiroProps) {
  const idBase = useId();
  const [aviso, setAviso] = useState('');
  const atual = useRef({ roteiro, chaveRegistro, onChange, paradasDecididas, desabilitado, origemTravada });
  useLayoutEffect(() => {
    atual.current = { roteiro, chaveRegistro, onChange, paradasDecididas, desabilitado, origemTravada };
  }, [roteiro, chaveRegistro, onChange, paradasDecididas, desabilitado, origemTravada]);
  const publicar = (novo: RoteiroEditavel) => {
    atual.current.roteiro = novo;
    atual.current.onChange(novo);
  };
  const botoes = useRef(new Map<string, HTMLButtonElement | null>());
  const focoPendente = useRef<string[]>([]);
  const tituloParadas = useRef<HTMLHeadingElement>(null);

  const erroDe = (campo: string) => problemas.find((p) => p.campo === campo)?.mensagem;
  const limiteAtingido = roteiro.paradas.length >= MAXIMO_PARADAS;

  const previa = usePreviaRota(pontosDoRoteiro(roteiro), {
    operacao,
    retornarOrigem: roteiro.retornarOrigem,
    identidade: JSON.stringify([chaveRegistro, roteiro]),
  });

  // Só devolve o foco a controles que continuam disponíveis após a edição.
  useEffect(() => {
    const chaves = focoPendente.current;
    if (!chaves.length) return;
    focoPendente.current = [];
    const botao = chaves.map((chave) => botoes.current.get(chave))
      .find((el) => el?.isConnected && !el.matches(':disabled') &&
        !el.closest('[inert], [hidden], [aria-hidden="true"]') &&
        (typeof el.checkVisibility !== 'function' || el.checkVisibility({ visibilityProperty: true })));
    const destino = botao ?? tituloParadas.current;
    if (destino && !destino.closest('[inert], [hidden], [aria-hidden="true"]')) destino.focus();
  });

  const alterarLocal = (campo: 'origem' | 'destino', valor: string, coordenadas: CoordenadaMapa | null) => {
    const estado = atual.current;
    if (estado.chaveRegistro !== chaveRegistro || estado.desabilitado || estado.roteiro[campo] !== roteiro[campo]) return;
    if (campo === 'origem' && estado.origemTravada) return;
    publicar({ ...estado.roteiro, [campo]: { endereco: valor, coordenadas } satisfies LocalRoteiro });
  };

  const alterarParada = (parada: RoteiroEditavel['paradas'][number], valor: string, coordenadas: CoordenadaMapa | null) => {
    const estado = atual.current;
    const vigente = estado.roteiro.paradas.find((p) => p.chave === parada.chave);
    if (estado.chaveRegistro !== chaveRegistro || estado.desabilitado || vigente !== parada ||
        paradaDecidida(parada, estado.paradasDecididas)) return;
    publicar({
      ...estado.roteiro,
      paradas: estado.roteiro.paradas.map((p) => p === vigente ? { ...p, endereco: valor, coordenadas } : p),
    });
  };

  const adicionar = () => {
    const vigente = atual.current.roteiro;
    if (vigente.paradas.length >= MAXIMO_PARADAS) return;
    publicar({ ...vigente, paradas: [...vigente.paradas, novaParada()] });
    setAviso(`Parada ${vigente.paradas.length + 1} adicionada.`);
  };

  const remover = (chave: string) => {
    const { roteiro: vigente, paradasDecididas: decididas } = atual.current;
    const indice = vigente.paradas.findIndex((p) => p.chave === chave);
    if (!podeRemoverParada(vigente.paradas, indice, decididas)) return;
    const restantes = vigente.paradas.filter((_, i) => i !== indice);
    const vizinhas = [restantes[indice], restantes[indice - 1]];
    focoPendente.current = [
      ...vizinhas.flatMap((p) => p ? [`remover-${p.chave}`, `subir-${p.chave}`, `descer-${p.chave}`] : []),
      'adicionar',
    ];
    publicar({ ...vigente, paradas: restantes });
    setAviso(`Parada ${indice + 1} removida.`);
  };

  const mover = (chave: string, direcao: -1 | 1) => {
    const { roteiro: vigente, paradasDecididas: decididas } = atual.current;
    const indice = vigente.paradas.findIndex((parada) => parada.chave === chave);
    const novo = moverParada(vigente, indice, direcao, decididas);
    if (novo === vigente) return;
    const sentido = direcao === -1 ? 'subir' : 'descer';
    const oposto = direcao === -1 ? 'descer' : 'subir';
    focoPendente.current = [`${sentido}-${chave}`, `${oposto}-${chave}`, 'adicionar'];
    publicar(novo);
    setAviso(`Parada movida para a posição ${indice + direcao + 1} de ${novo.paradas.length}.`);
  };

  const registrar = (chave: string) => (el: HTMLButtonElement | null) => {
    botoes.current.set(chave, el);
  };

  const podeMover = (indice: number, direcao: -1 | 1) =>
    !desabilitado && moverParada(roteiro, indice, direcao, paradasDecididas) !== roteiro;

  if (variante === 'timeline') {
    return (
      <fieldset className="flex h-full min-w-0 flex-1 flex-col gap-3" disabled={desabilitado}>
        <legend className="mb-4 text-xs font-bold tracking-wide text-text-muted uppercase">
          Roteiro da viagem
        </legend>

        <div className="relative flex flex-col">
          {/* Origem */}
          <div className="relative flex gap-3 pb-3">
            <div className="flex w-5 shrink-0 flex-col items-center pt-7" aria-hidden="true">
              <span className="h-3 w-3 rounded-full border-2 border-primary bg-primary shadow-2xs" />
              <span className="mt-1 w-0.5 flex-1 bg-border-strong" />
            </div>
            <div className="min-w-0 flex-1">
              <SeletorLocalMapa
                id={`${idBase}-origem`}
                chaveRegistro={chaveRegistro}
                label={origemTravada ? 'Origem (registrada no início da viagem)' : 'Origem'}
                valor={roteiro.origem.endereco}
                coordenadas={roteiro.origem.coordenadas}
                onChange={(valor, coords) => alterarLocal('origem', valor, coords)}
                operacao={operacao}
                exibicaoMapa="expansivel"
                compacto
                obrigatorio
                desabilitado={desabilitado || origemTravada}
                erro={erroDe('origem')}
              />
            </div>
          </div>

          {/* Paradas intermediárias (dinâmicas) */}
          <div ref={tituloParadas} tabIndex={-1} className="outline-none">
            {roteiro.paradas.length > 0 && (
              <ol className="m-0 list-none p-0">
                {roteiro.paradas.map((parada, i) => {
                  const fixa = paradaDecidida(parada, paradasDecididas);
                  const rotulo = `Parada ${i + 1}`;
                  return (
                    <li key={parada.chave} className="relative flex gap-3 pb-3 motion-safe:animate-tab-fade">
                      <div className="flex w-5 shrink-0 flex-col items-center" aria-hidden="true">
                        <span className="h-6 w-0.5 bg-border-strong" />
                        <span className="my-1 h-2.5 w-2.5 rounded-full border-2 border-primary/70 bg-surface" />
                        <span className="w-0.5 flex-1 bg-border-strong" />
                      </div>
                      <div className="min-w-0 flex-1 rounded-lg border border-border/80 bg-surface p-2.5">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <SeletorLocalMapa
                              id={`${idBase}-${parada.chave}`}
                              chaveRegistro={JSON.stringify([chaveRegistro, parada.chave])}
                              label={fixa ? `${rotulo} (decisão registrada)` : rotulo}
                              valor={parada.endereco}
                              coordenadas={parada.coordenadas}
                              onChange={(valor, coords) => alterarParada(parada, valor, coords)}
                              operacao={operacao}
                              exibicaoMapa="expansivel"
                              compacto
                              obrigatorio
                              desabilitado={desabilitado || fixa}
                              erro={erroDe(`parada-${parada.chave}`)}
                            />
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5 pt-5">
                            <button
                              ref={registrar(`subir-${parada.chave}`)}
                              type="button"
                              onClick={() => mover(parada.chave, -1)}
                              disabled={!podeMover(i, -1)}
                              title={`Subir ${rotulo.toLowerCase()}`}
                              aria-label={`Subir ${rotulo.toLowerCase()}`}
                              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-35"
                            >
                              <ArrowUp size={14} aria-hidden="true" />
                            </button>
                            <button
                              ref={registrar(`descer-${parada.chave}`)}
                              type="button"
                              onClick={() => mover(parada.chave, 1)}
                              disabled={!podeMover(i, 1)}
                              title={`Descer ${rotulo.toLowerCase()}`}
                              aria-label={`Descer ${rotulo.toLowerCase()}`}
                              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-35"
                            >
                              <ArrowDown size={14} aria-hidden="true" />
                            </button>
                            <button
                              ref={registrar(`remover-${parada.chave}`)}
                              type="button"
                              onClick={() => remover(parada.chave)}
                              disabled={desabilitado || !podeRemoverParada(roteiro.paradas, i, paradasDecididas)}
                              title={`Remover ${rotulo.toLowerCase()}`}
                              aria-label={`Remover ${rotulo.toLowerCase()}`}
                              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-text-muted transition-colors hover:bg-danger-soft hover:text-danger disabled:cursor-not-allowed disabled:opacity-35"
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            {/* Botão discreto de "+ Adicionar parada" na linha entre Origem e Destino */}
            <div className="relative my-4 flex items-center gap-3">
              <div className="flex w-5 shrink-0 flex-col items-center self-stretch" aria-hidden="true">
                <span className="w-0.5 flex-1 border-l-2 border-dashed border-border-strong" />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  ref={registrar('adicionar')}
                  type="button"
                  onClick={adicionar}
                  disabled={desabilitado || limiteAtingido}
                  aria-describedby={limiteAtingido ? `${idBase}-limite` : undefined}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-dashed border-primary/40 bg-primary-soft/50 px-3 py-1 text-xs font-semibold text-primary transition-colors hover:border-primary hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Plus size={13} aria-hidden="true" />
                  Adicionar parada
                  <span className="font-normal text-text-muted">
                    ({roteiro.paradas.length}/{MAXIMO_PARADAS})
                  </span>
                </button>
                {limiteAtingido && (
                  <span id={`${idBase}-limite`} className="text-xs text-text-muted">
                    Limite atingido
                  </span>
                )}
              </div>
            </div>
            {erroDe('paradas') && <p className="mb-2 pl-8 text-xs text-danger">{erroDe('paradas')}</p>}
          </div>

          {/* Destino */}
          <div className="relative flex gap-3">
            <div className="flex w-5 shrink-0 flex-col items-center pt-0" aria-hidden="true">
              <span className="h-6 w-0.5 bg-border-strong" />
              <MapPin size={16} className="mt-0.5 shrink-0 text-danger" />
            </div>
            <div className="min-w-0 flex-1">
              <SeletorLocalMapa
                id={`${idBase}-destino`}
                chaveRegistro={chaveRegistro}
                label="Destino"
                valor={roteiro.destino.endereco}
                coordenadas={roteiro.destino.coordenadas}
                onChange={(valor, coords) => alterarLocal('destino', valor, coords)}
                operacao={operacao}
                exibicaoMapa="expansivel"
                compacto
                obrigatorio
                desabilitado={desabilitado}
                erro={erroDe('destino')}
              />
            </div>
          </div>
        </div>

        <div className="mt-auto flex flex-col gap-2.5 pt-2">
          <label
            className={cn(
              'flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm transition-all duration-200 ease-out motion-reduce:transition-none',
              desabilitado && 'cursor-not-allowed opacity-60',
              roteiro.retornarOrigem
                ? 'border-primary/45 bg-primary-soft/60 font-semibold text-primary'
                : 'border-border bg-surface-alt/60 text-text hover:border-border-strong',
            )}
          >
            <input
              type="checkbox"
              checked={roteiro.retornarOrigem}
              onChange={(e) => publicar({ ...atual.current.roteiro, retornarOrigem: e.target.checked })}
              disabled={desabilitado}
              className="h-4 w-4 shrink-0 accent-primary"
            />
            <span className="flex items-center gap-1.5">
              {roteiro.retornarOrigem && <RotateCcw size={14} className="shrink-0" aria-hidden="true" />}
              Retornar à origem no fim
            </span>
          </label>

          {previa.tipo !== 'incompleto' && <PreviaRoteiro previa={previa} operacao={operacao} />}
          {previa.tipo !== 'mapas-desativados' && renderizarMapa?.(roteiro, previa.tipo === 'pronto' ? previa.rota : null)}
        </div>

        <p className="sr-only" role="status" aria-live="polite">
          {aviso}
        </p>
      </fieldset>
    );
  }

  return (
    <fieldset className="space-y-4" disabled={desabilitado}>
      <legend className="text-sm font-semibold text-text-strong">Roteiro</legend>

      <SeletorLocalMapa
        id={`${idBase}-origem`}
        chaveRegistro={chaveRegistro}
        label={origemTravada ? 'Origem (registrada no início da viagem)' : 'Origem'}
        valor={roteiro.origem.endereco}
        coordenadas={roteiro.origem.coordenadas}
        onChange={(valor, coords) => alterarLocal('origem', valor, coords)}
        operacao={operacao}
        exibicaoMapa="expansivel"
        obrigatorio
        desabilitado={desabilitado || origemTravada}
        erro={erroDe('origem')}
      />

      <section aria-labelledby={`${idBase}-paradas`} className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 ref={tituloParadas} tabIndex={-1} id={`${idBase}-paradas`} className="text-sm font-semibold text-text-strong">
            Paradas intermediárias
          </h3>
          <span className="text-xs text-text-muted">
            {roteiro.paradas.length} de {MAXIMO_PARADAS}
          </span>
        </div>

        {roteiro.paradas.length === 0 ? (
          <p className="text-sm text-text-muted">Sem paradas: a viagem vai direto da origem ao destino.</p>
        ) : (
          <ol className="space-y-3">
            {roteiro.paradas.map((parada, i) => {
              const fixa = paradaDecidida(parada, paradasDecididas);
              const rotulo = `Parada ${i + 1}`;
              return (
                <li key={parada.chave} className="rounded-lg border border-border p-3">
                  <SeletorLocalMapa
                    id={`${idBase}-${parada.chave}`}
                    chaveRegistro={JSON.stringify([chaveRegistro, parada.chave])}
                    label={fixa ? `${rotulo} (decisão registrada)` : rotulo}
                    valor={parada.endereco}
                    coordenadas={parada.coordenadas}
                    onChange={(valor, coords) => alterarParada(parada, valor, coords)}
                    operacao={operacao}
                    exibicaoMapa="expansivel"
                    obrigatorio
                    desabilitado={desabilitado || fixa}
                    erro={erroDe(`parada-${parada.chave}`)}
                  />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      ref={registrar(`subir-${parada.chave}`)}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => mover(parada.chave, -1)}
                      disabled={!podeMover(i, -1)}
                      aria-label={`Subir ${rotulo.toLowerCase()}`}
                    >
                      <ArrowUp aria-hidden="true" className="h-4 w-4" /> Subir
                    </Button>
                    <Button
                      ref={registrar(`descer-${parada.chave}`)}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => mover(parada.chave, 1)}
                      disabled={!podeMover(i, 1)}
                      aria-label={`Descer ${rotulo.toLowerCase()}`}
                    >
                      <ArrowDown aria-hidden="true" className="h-4 w-4" /> Descer
                    </Button>
                    <Button
                      ref={registrar(`remover-${parada.chave}`)}
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      onClick={() => remover(parada.chave)}
                      disabled={desabilitado || !podeRemoverParada(roteiro.paradas, i, paradasDecididas)}
                      aria-label={`Remover ${rotulo.toLowerCase()}`}
                    >
                      <Trash2 aria-hidden="true" className="h-4 w-4" /> Remover
                    </Button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        <div>
          <Button
            ref={registrar('adicionar')}
            type="button"
            variant="outline"
            size="sm"
            onClick={adicionar}
            disabled={desabilitado || limiteAtingido}
            aria-describedby={limiteAtingido ? `${idBase}-limite` : undefined}
          >
            <Plus aria-hidden="true" className="h-4 w-4" /> Adicionar parada
          </Button>
          {limiteAtingido && (
            <p id={`${idBase}-limite`} className="mt-1 text-xs text-text-muted">
              Limite de {MAXIMO_PARADAS} paradas atingido.
            </p>
          )}
          {erroDe('paradas') && <p className="mt-1 text-xs text-danger">{erroDe('paradas')}</p>}
        </div>
      </section>

      <SeletorLocalMapa
        id={`${idBase}-destino`}
        chaveRegistro={chaveRegistro}
        label="Destino"
        valor={roteiro.destino.endereco}
        coordenadas={roteiro.destino.coordenadas}
        onChange={(valor, coords) => alterarLocal('destino', valor, coords)}
        operacao={operacao}
        exibicaoMapa="expansivel"
        obrigatorio
        desabilitado={desabilitado}
        erro={erroDe('destino')}
      />

      <Checkbox
        checked={roteiro.retornarOrigem}
        onChange={(e) => publicar({ ...atual.current.roteiro, retornarOrigem: e.target.checked })}
        disabled={desabilitado}
      >
        Retornar à origem no fim
      </Checkbox>

      <PreviaRoteiro previa={previa} operacao={operacao} />
      {previa.tipo !== 'mapas-desativados' && renderizarMapa?.(roteiro, previa.tipo === 'pronto' ? previa.rota : null)}

      <p className="sr-only" role="status" aria-live="polite">
        {aviso}
      </p>
    </fieldset>
  );
}

function PreviaRoteiro({ previa, operacao }: { previa: EstadoPreviaRota; operacao: OperacaoMapa }) {
  return (
    <div className="rounded-lg border border-border bg-surface-alt p-3 text-sm text-text motion-safe:animate-tab-fade" data-testid="previa-roteiro" role="status" aria-atomic="true">
      {textoPreviaRota(previa, operacao)}
      {previa.tipo === 'indisponivel' && <Button type="button" size="sm" variant="outline" className="mt-2" onClick={previa.tentarNovamente}>
        Tentar novamente
      </Button>}
    </div>
  );
}
