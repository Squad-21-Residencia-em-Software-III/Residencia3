import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { SeletorLocalMapa } from '../mapas/SeletorLocalMapa';
import { mapasApi } from '../../services/api/mapasApi';
import { recursoAtivo } from '../../config/recursosBackend';
import type { CoordenadaMapa, OperacaoMapa, RespostaRotaMapa } from '../../types/mapa';
import {
  MAXIMO_PARADAS,
  moverParada,
  novaParada,
  pontosDoRoteiro,
  type LocalRoteiro,
  type ProblemaRoteiro,
  type RoteiroEditavel,
} from '../../utils/roteiroAdministrativo';

// Editor de roteiro com várias paradas (SCRUM-282). Só monta o roteiro e mostra a prévia da distância;
// quem usa decide quando enviar (SCRUM-281) e liga a tela pela chave `multiplasParadas`.

export const editorParadasDisponivel = () => recursoAtivo('multiplasParadas');

export const ATRASO_PREVIA_MS = 600;

type EstadoPrevia =
  | { tipo: 'incompleto' }
  | { tipo: 'calculando' }
  | { tipo: 'pronto'; rota: RespostaRotaMapa }
  | { tipo: 'indisponivel' };

export interface EditorRoteiroProps {
  roteiro: RoteiroEditavel;
  onChange: (roteiro: RoteiroEditavel) => void;
  operacao?: OperacaoMapa;
  /** Ids das paradas já realizadas: não mudam de lugar nem saem do roteiro (Q17). */
  paradasRealizadas?: ReadonlySet<number>;
  /** Problemas de `validarRoteiro`, mostrados só depois de tentar enviar. */
  problemas?: ProblemaRoteiro[];
  desabilitado?: boolean;
}

const formatarDistancia = (metros: number) =>
  metros < 1000
    ? `${Math.round(metros)} m`
    : `${(metros / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`;

export function EditorRoteiro({
  roteiro,
  onChange,
  operacao = 'ADM',
  paradasRealizadas = new Set<number>(),
  problemas = [],
  desabilitado = false,
}: EditorRoteiroProps) {
  const idBase = useId();
  const [aviso, setAviso] = useState('');
  const [previa, setPrevia] = useState<EstadoPrevia>({ tipo: 'incompleto' });
  const botoes = useRef(new Map<string, HTMLButtonElement | null>());
  const focoPendente = useRef<string | null>(null);

  const erroDe = (campo: string) => problemas.find((p) => p.campo === campo)?.mensagem;
  const realizada = (id?: number) => id !== undefined && paradasRealizadas.has(id);
  const limiteAtingido = roteiro.paradas.length >= MAXIMO_PARADAS;

  // Prévia: recalcula depois de uma pausa na edição. Qualquer mudança descarta o resultado anterior.
  const pontos = pontosDoRoteiro(roteiro);
  const chavePontos = JSON.stringify([pontos, roteiro.retornarOrigem]);
  useEffect(() => {
    const completos = pontos.every((p): p is CoordenadaMapa => p !== null);
    if (!completos) {
      setPrevia({ tipo: 'incompleto' });
      return;
    }
    setPrevia({ tipo: 'calculando' });
    const controle = new AbortController();
    const espera = setTimeout(() => {
      mapasApi
        .calcularRota({ pontos, operacao, retornarOrigem: roteiro.retornarOrigem, signal: controle.signal })
        .then((rota) => {
          if (!controle.signal.aborted) setPrevia({ tipo: 'pronto', rota });
        })
        .catch(() => {
          if (!controle.signal.aborted) setPrevia({ tipo: 'indisponivel' });
        });
    }, ATRASO_PREVIA_MS);
    return () => {
      clearTimeout(espera);
      controle.abort();
    };
    // `chavePontos` resume os pontos e o retorno; `pontos` muda de referência a cada render.
  }, [chavePontos, operacao]);

  // Mantém o foco no botão de quem foi movido (ou no vizinho, se chegou na ponta).
  useEffect(() => {
    const chave = focoPendente.current;
    if (!chave) return;
    focoPendente.current = null;
    botoes.current.get(chave)?.focus();
  });

  const alterarLocal = (campo: 'origem' | 'destino', valor: string, coordenadas: CoordenadaMapa | null) =>
    onChange({ ...roteiro, [campo]: { endereco: valor, coordenadas } satisfies LocalRoteiro });

  const alterarParada = (indice: number, valor: string, coordenadas: CoordenadaMapa | null) =>
    onChange({
      ...roteiro,
      paradas: roteiro.paradas.map((p, i) => (i === indice ? { ...p, endereco: valor, coordenadas } : p)),
    });

  const adicionar = () => {
    if (limiteAtingido) return;
    onChange({ ...roteiro, paradas: [...roteiro.paradas, novaParada()] });
    setAviso(`Parada ${roteiro.paradas.length + 1} adicionada.`);
  };

  const remover = (indice: number) => {
    const parada = roteiro.paradas[indice];
    if (!parada || realizada(parada.id)) return;
    const restantes = roteiro.paradas.filter((_, i) => i !== indice);
    onChange({ ...roteiro, paradas: restantes });
    setAviso(`Parada ${indice + 1} removida.`);
    const vizinha = restantes[Math.min(indice, restantes.length - 1)];
    focoPendente.current = vizinha ? `remover-${vizinha.chave}` : 'adicionar';
  };

  const mover = (indice: number, direcao: -1 | 1) => {
    const novo = moverParada(roteiro, indice, direcao, paradasRealizadas);
    if (novo === roteiro) return;
    const parada = roteiro.paradas[indice]!;
    const posicao = indice + direcao;
    onChange(novo);
    setAviso(`Parada movida para a posição ${posicao + 1} de ${novo.paradas.length}.`);
    const naPonta = posicao === 0 || posicao === novo.paradas.length - 1;
    const sentido = direcao === -1 ? 'subir' : 'descer';
    const oposto = direcao === -1 ? 'descer' : 'subir';
    focoPendente.current = `${naPonta ? oposto : sentido}-${parada.chave}`;
  };

  const registrar = (chave: string) => (el: HTMLButtonElement | null) => {
    botoes.current.set(chave, el);
  };

  const podeMover = (indice: number, direcao: -1 | 1) =>
    !desabilitado && moverParada(roteiro, indice, direcao, paradasRealizadas) !== roteiro;

  return (
    <fieldset className="space-y-4" disabled={desabilitado}>
      <legend className="text-sm font-semibold text-text-strong">Roteiro</legend>

      <SeletorLocalMapa
        id={`${idBase}-origem`}
        label="Origem"
        valor={roteiro.origem.endereco}
        coordenadas={roteiro.origem.coordenadas}
        onChange={(valor, coords) => alterarLocal('origem', valor, coords)}
        operacao={operacao}
        exibicaoMapa="expansivel"
        obrigatorio
        desabilitado={desabilitado}
        erro={erroDe('origem')}
      />

      <section aria-labelledby={`${idBase}-paradas`} className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id={`${idBase}-paradas`} className="text-sm font-semibold text-text-strong">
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
              const fixa = realizada(parada.id);
              const rotulo = `Parada ${i + 1}`;
              return (
                <li key={parada.chave} className="rounded-lg border border-border p-3">
                  <SeletorLocalMapa
                    id={`${idBase}-${parada.chave}`}
                    chaveRegistro={parada.chave}
                    label={fixa ? `${rotulo} (já realizada)` : rotulo}
                    valor={parada.endereco}
                    coordenadas={parada.coordenadas}
                    onChange={(valor, coords) => alterarParada(i, valor, coords)}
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
                      onClick={() => mover(i, -1)}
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
                      onClick={() => mover(i, 1)}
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
                      onClick={() => remover(i)}
                      disabled={desabilitado || fixa}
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
        onChange={(e) => onChange({ ...roteiro, retornarOrigem: e.target.checked })}
        disabled={desabilitado}
      >
        Retornar à origem no fim
      </Checkbox>

      <PreviaRoteiro previa={previa} />

      <p className="sr-only" role="status" aria-live="polite">
        {aviso}
      </p>
    </fieldset>
  );
}

function PreviaRoteiro({ previa }: { previa: EstadoPrevia }) {
  let texto: string;
  if (previa.tipo === 'incompleto') {
    texto = 'Escolha todos os locais no mapa ou na busca para ver a distância do roteiro completo.';
  } else if (previa.tipo === 'calculando') {
    texto = 'Calculando a distância…';
  } else if (previa.tipo === 'indisponivel') {
    texto = 'Não foi possível calcular a rota agora. Você pode continuar e salvar a viagem mesmo assim.';
  } else if (previa.rota.metodo === 'OSRM') {
    texto = `Rota calculada: ${formatarDistancia(previa.rota.distanciaMetros)}.`;
  } else {
    texto = `Distância aproximada em linha reta: ${formatarDistancia(previa.rota.distanciaMetros)}. O serviço de rotas está indisponível.`;
  }
  return (
    <div className="rounded-lg border border-border bg-surface-alt p-3 text-sm text-text" data-testid="previa-roteiro">
      {texto}
    </div>
  );
}
