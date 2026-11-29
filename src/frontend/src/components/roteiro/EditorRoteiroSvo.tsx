import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Button } from '../ui/Button';
import { SeletorLocalMapa } from '../mapas/SeletorLocalMapa';
import { recursoAtivo } from '../../config/recursosBackend';
import { textoPreviaRota, usePreviaRota } from '../../hooks/usePreviaRota';
import type { CoordenadaMapa } from '../../types/mapa';
import {
  moverEtapa,
  pontosDoRoteiroSvo,
  rotuloEtapa,
  type ProblemaRoteiroSvo,
  type RoteiroSvo,
} from '../../utils/roteiroSvo';

// Planejamento do deslocamento SVO compartilhado (SCRUM-284). Componente controlado: só monta o
// roteiro e mostra a prévia. Quem usa liga pela chave `mapasSvo` e envia quando a SCRUM-283 existir.
// Não marca coleta nem entrega pelo GPS: isso é decisão da equipe.

export const roteiroSvoDisponivel = () => recursoAtivo('mapasSvo');

export interface EditorRoteiroSvoProps {
  roteiro: RoteiroSvo;
  onChange: (roteiro: RoteiroSvo) => void;
  /** Ids das etapas já realizadas: não mudam de lugar nem de endereço. */
  etapasRealizadas?: ReadonlySet<number>;
  problemas?: ProblemaRoteiroSvo[];
  desabilitado?: boolean;
}

export function EditorRoteiroSvo({
  roteiro,
  onChange,
  etapasRealizadas = new Set<number>(),
  problemas = [],
  desabilitado = false,
}: EditorRoteiroSvoProps) {
  const idBase = useId();
  const [aviso, setAviso] = useState('');
  const botoes = useRef(new Map<string, HTMLButtonElement | null>());
  const focoPendente = useRef<string | null>(null);
  const previa = usePreviaRota(pontosDoRoteiroSvo(roteiro), { operacao: 'SVO' });

  useEffect(() => {
    const chave = focoPendente.current;
    if (!chave) return;
    focoPendente.current = null;
    botoes.current.get(chave)?.focus();
  });

  const erroDe = (campo: string) => problemas.find((p) => p.campo === campo)?.mensagem;
  const errosGerais = problemas.filter((p) => p.campo === 'etapas');
  const realizada = (id?: number) => id !== undefined && etapasRealizadas.has(id);
  const podeMover = (i: number, d: -1 | 1) => !desabilitado && moverEtapa(roteiro, i, d, etapasRealizadas) !== roteiro;

  const alterarPonta = (campo: 'origem' | 'destinoFinal', endereco: string, coordenadas: CoordenadaMapa | null) =>
    onChange({ ...roteiro, [campo]: { endereco, coordenadas } });

  const alterarEtapa = (indice: number, endereco: string, coordenadas: CoordenadaMapa | null) =>
    onChange({ ...roteiro, etapas: roteiro.etapas.map((e, i) => (i === indice ? { ...e, endereco, coordenadas } : e)) });

  const mover = (indice: number, direcao: -1 | 1) => {
    const novo = moverEtapa(roteiro, indice, direcao, etapasRealizadas);
    if (novo === roteiro) return;
    const etapa = roteiro.etapas[indice]!;
    const posicao = indice + direcao;
    onChange(novo);
    setAviso(`${rotuloEtapa(etapa)} movida para a posição ${posicao + 1} de ${novo.etapas.length}.`);
    // Se a etapa não puder seguir no mesmo sentido, o foco vai para o botão oposto.
    const seguir = moverEtapa(novo, posicao, direcao, etapasRealizadas) !== novo;
    const sentido = direcao === -1 ? 'subir' : 'descer';
    const oposto = direcao === -1 ? 'descer' : 'subir';
    focoPendente.current = `${seguir ? sentido : oposto}-${etapa.chave}`;
  };

  const registrar = (chave: string) => (el: HTMLButtonElement | null) => {
    botoes.current.set(chave, el);
  };

  return (
    <fieldset className="space-y-4" disabled={desabilitado}>
      <legend className="text-sm font-semibold text-text-strong">Roteiro do deslocamento</legend>

      <SeletorLocalMapa
        id={`${idBase}-origem`}
        label="Saída"
        dica="Começa na sede do SVO. Troque se o veículo sair de outro lugar."
        valor={roteiro.origem.endereco}
        coordenadas={roteiro.origem.coordenadas}
        onChange={(v, c) => alterarPonta('origem', v, c)}
        operacao="SVO"
        exibicaoMapa="expansivel"
        obrigatorio
        desabilitado={desabilitado}
        erro={erroDe('origem')}
      />

      <section aria-labelledby={`${idBase}-etapas`} className="space-y-3">
        <h3 id={`${idBase}-etapas`} className="text-sm font-semibold text-text-strong">
          Coletas e entregas, na ordem do percurso
        </h3>
        <p className="text-xs text-text-muted">A entrega de cada ordem fica sempre depois da coleta dela.</p>
        <ol className="space-y-3">
          {roteiro.etapas.map((etapa, i) => {
            const fixa = realizada(etapa.id);
            const rotulo = rotuloEtapa(etapa);
            return (
              <li key={etapa.chave} className="rounded-lg border border-border p-3">
                <SeletorLocalMapa
                  id={`${idBase}-${etapa.chave}`}
                  chaveRegistro={etapa.chave}
                  label={`${i + 1}. ${rotulo}${fixa ? ' (já realizada)' : ''}`}
                  valor={etapa.endereco}
                  coordenadas={etapa.coordenadas}
                  onChange={(v, c) => alterarEtapa(i, v, c)}
                  operacao="SVO"
                  exibicaoMapa="expansivel"
                  obrigatorio
                  desabilitado={desabilitado || fixa}
                  erro={erroDe(etapa.chave)}
                />
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    ref={registrar(`subir-${etapa.chave}`)}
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
                    ref={registrar(`descer-${etapa.chave}`)}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => mover(i, 1)}
                    disabled={!podeMover(i, 1)}
                    aria-label={`Descer ${rotulo.toLowerCase()}`}
                  >
                    <ArrowDown aria-hidden="true" className="h-4 w-4" /> Descer
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
        {errosGerais.map((p) => (
          <p key={p.mensagem} className="text-xs text-danger">
            {p.mensagem}
          </p>
        ))}
      </section>

      <SeletorLocalMapa
        id={`${idBase}-destino-final`}
        label="Destino final"
        dica="Volta à sede do SVO. Troque se o deslocamento terminar em outro lugar."
        valor={roteiro.destinoFinal.endereco}
        coordenadas={roteiro.destinoFinal.coordenadas}
        onChange={(v, c) => alterarPonta('destinoFinal', v, c)}
        operacao="SVO"
        exibicaoMapa="expansivel"
        obrigatorio
        desabilitado={desabilitado}
        erro={erroDe('destinoFinal')}
      />

      <div className="rounded-lg border border-border bg-surface-alt p-3 text-sm text-text" data-testid="previa-roteiro-svo">
        {textoPreviaRota(previa)}
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {aviso}
      </p>
    </fieldset>
  );
}
