import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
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
    <div className="rounded-lg border border-border bg-surface-alt p-3 text-sm text-text" data-testid="previa-roteiro" role="status" aria-atomic="true">
      {textoPreviaRota(previa, operacao)}
    </div>
  );
}
