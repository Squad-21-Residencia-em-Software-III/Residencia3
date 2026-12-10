import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui';
import { SeletorLocalMapa } from '../mapas/SeletorLocalMapa';
import { VisualizadorRotaMapa } from '../mapas/VisualizadorRotaMapa';
import { textoPreviaRota, usePreviaRota } from '../../hooks/usePreviaRota';
import type { CoordenadaMapa } from '../../types/mapa';
import {
  moverEtapa,
  pontosDoRoteiroSvo,
  pontosVisuaisRoteiroSvo,
  rotuloEtapa,
  type EtapaSvo,
  type ProblemaRoteiroSvo,
  type RoteiroSvo,
} from '../../utils/roteiroSvo';

const SEM_ETAPAS_REALIZADAS: ReadonlySet<number> = new Set();

export interface EditorRoteiroSvoProps {
  roteiro: RoteiroSvo;
  onChange: (roteiro: RoteiroSvo) => void;
  /** Identidade do deslocamento e da revisão carregada do servidor. */
  chaveRegistro: string | number;
  /** Ids das etapas já realizadas: não mudam de lugar nem de endereço. */
  etapasRealizadas?: ReadonlySet<number>;
  problemas?: ProblemaRoteiroSvo[];
  desabilitado?: boolean;
  origemBloqueada?: boolean;
}

export function EditorRoteiroSvo({
  roteiro,
  onChange,
  chaveRegistro,
  etapasRealizadas = SEM_ETAPAS_REALIZADAS,
  problemas = [],
  desabilitado = false,
  origemBloqueada = false,
}: EditorRoteiroSvoProps) {
  const idBase = useId();
  const [aviso, setAviso] = useState('');
  const botoes = useRef(new Map<string, HTMLButtonElement | null>());
  const focoPendente = useRef<string[]>([]);
  const tituloEtapas = useRef<HTMLHeadingElement>(null);
  const vigente = useRef({ roteiro, onChange, etapasRealizadas, desabilitado });
  const contexto = useRef<symbol | null>(null);
  const intencao = useMemo(() => Symbol(), [chaveRegistro, desabilitado, origemBloqueada]);
  useLayoutEffect(() => {
    vigente.current = { roteiro, onChange, etapasRealizadas, desabilitado };
  }, [roteiro, onChange, etapasRealizadas, desabilitado]);
  useLayoutEffect(() => {
    contexto.current = intencao;
    focoPendente.current = [];
    return () => { contexto.current = null; };
  }, [intencao]);

  const previa = usePreviaRota(pontosDoRoteiroSvo(roteiro), {
    operacao: 'SVO',
    retornarOrigem: roteiro.retornarOrigem,
    identidade: JSON.stringify([chaveRegistro, roteiro]),
  });

  useEffect(() => {
    const chaves = focoPendente.current;
    if (!chaves.length) return;
    focoPendente.current = [];
    const botao = chaves.map((chave) => botoes.current.get(chave))
      .find((el) => el?.isConnected && !el.matches(':disabled') &&
        !el.closest('[inert], [hidden], [aria-hidden="true"]') &&
        (typeof el.checkVisibility !== 'function' || el.checkVisibility({ visibilityProperty: true })));
    (botao ?? tituloEtapas.current)?.focus();
  });

  const erroDe = (campo: string) => problemas.find((p) => p.campo === campo)?.mensagem;
  const errosGerais = problemas.filter((p) => p.campo === 'etapas');
  const realizada = (id?: number, realizadas = etapasRealizadas) => id !== undefined && realizadas.has(id);
  const podeMover = (i: number, d: -1 | 1) => !desabilitado && moverEtapa(roteiro, i, d, etapasRealizadas) !== roteiro;

  const publicar = (novo: RoteiroSvo) => {
    vigente.current.roteiro = novo;
    vigente.current.onChange(novo);
  };

  const alterarPonta = (campo: 'origem' | 'destinoFinal', endereco: string, coordenadas: CoordenadaMapa | null) => {
    const atual = vigente.current;
    if (contexto.current !== intencao || atual.desabilitado || (campo === 'origem' && origemBloqueada) || atual.roteiro[campo] !== roteiro[campo]) return;
    publicar({ ...atual.roteiro, [campo]: { endereco, coordenadas } });
  };

  const alterarEtapa = (etapa: EtapaSvo, endereco: string, coordenadas: CoordenadaMapa | null) => {
    const atual = vigente.current;
    if (contexto.current !== intencao || atual.desabilitado || realizada(etapa.id, atual.etapasRealizadas) ||
        atual.roteiro.etapas.find((e) => e.chave === etapa.chave) !== etapa) return;
    publicar({
      ...atual.roteiro,
      etapas: atual.roteiro.etapas.map((e) => e === etapa ? { ...e, endereco, coordenadas } : e),
    });
  };

  const mover = (etapa: EtapaSvo, direcao: -1 | 1) => {
    const atual = vigente.current;
    if (contexto.current !== intencao || atual.desabilitado) return;
    const indice = atual.roteiro.etapas.indexOf(etapa);
    const novo = moverEtapa(atual.roteiro, indice, direcao, atual.etapasRealizadas);
    if (novo === atual.roteiro) return;
    const sentido = direcao === -1 ? 'subir' : 'descer';
    const oposto = direcao === -1 ? 'descer' : 'subir';
    focoPendente.current = [sentido + '-' + etapa.chave, oposto + '-' + etapa.chave];
    publicar(novo);
    setAviso(rotuloEtapa(etapa) + ' movida para a posição ' + (indice + direcao + 1) + ' de ' + novo.etapas.length + '.');
  };

  const registrar = (chave: string) => (el: HTMLButtonElement | null) => {
    botoes.current.set(chave, el);
  };

  return (
    <fieldset className="min-w-0 space-y-4" disabled={desabilitado}>
      <legend className="text-sm font-semibold text-text-strong">Roteiro do deslocamento</legend>

      <SeletorLocalMapa
        id={`${idBase}-origem`}
        chaveRegistro={chaveRegistro}
        label="Saída"
        dica="Começa na sede do SVO. Troque se o veículo sair de outro lugar."
        valor={roteiro.origem.endereco}
        coordenadas={roteiro.origem.coordenadas}
        onChange={(v, c) => alterarPonta('origem', v, c)}
        operacao="SVO"
        exibicaoMapa="expansivel"
        obrigatorio
        maxLength={255}
        desabilitado={desabilitado || origemBloqueada}
        erro={erroDe('origem')}
      />

      <section aria-labelledby={`${idBase}-etapas`} className="space-y-3">
        <h3 ref={tituloEtapas} tabIndex={-1} id={`${idBase}-etapas`} className="text-sm font-semibold text-text-strong">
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
                  chaveRegistro={JSON.stringify([chaveRegistro, etapa.chave])}
                  label={`${i + 1}. ${rotulo}${fixa ? ' (já realizada)' : ''}`}
                  valor={etapa.endereco}
                  coordenadas={etapa.coordenadas}
                  onChange={(v, c) => alterarEtapa(etapa, v, c)}
                  operacao="SVO"
                  exibicaoMapa="expansivel"
                  maxLength={255}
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
                    onClick={() => mover(etapa, -1)}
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
                    onClick={() => mover(etapa, 1)}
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
        chaveRegistro={chaveRegistro}
        label="Destino final"
        dica="Volta à sede do SVO. Troque se o deslocamento terminar em outro lugar."
        valor={roteiro.destinoFinal.endereco}
        coordenadas={roteiro.destinoFinal.coordenadas}
        onChange={(v, c) => alterarPonta('destinoFinal', v, c)}
        operacao="SVO"
        exibicaoMapa="expansivel"
        obrigatorio
        desabilitado={desabilitado}
        maxLength={255}
        erro={erroDe('destinoFinal')}
      />

      <Checkbox
        disabled={desabilitado}
        checked={roteiro.retornarOrigem ?? false}
        onChange={(e) => publicar({ ...vigente.current.roteiro, retornarOrigem: e.currentTarget.checked })}
      >Retornar à origem após o destino final</Checkbox>

      <div className="rounded-lg border border-border bg-surface-alt p-3 text-sm text-text" data-testid="previa-roteiro-svo" role="status" aria-atomic="true">
        {textoPreviaRota(previa)}
        {previa.tipo === 'indisponivel' && <Button type="button" size="sm" variant="outline" className="mt-2" onClick={previa.tentarNovamente}>
          Tentar novamente
        </Button>}
      </div>

      {previa.tipo !== 'mapas-desativados' && (
        <VisualizadorRotaMapa
          exibicaoMapa="expansivel"
          pontos={pontosVisuaisRoteiroSvo(roteiro)}
          rotaPlanejada={previa.tipo === 'pronto' ? previa.rota : null}
        />
      )}

      <p className="sr-only" role="status" aria-live="polite">
        {aviso}
      </p>
    </fieldset>
  );
}
