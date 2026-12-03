import { useEffect, useRef, useState } from 'react';
import { VisualizadorRotaMapa } from '../../components/mapas/VisualizadorRotaMapa';
import { EditorRoteiroSvo } from '../../components/roteiro/EditorRoteiroSvo';
import { Alert, Button, Select, Textarea } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { useRoteiroSvoPorOrdem } from '../../hooks/useRoteiroSvoPorOrdem';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import { roteiroSvoApi, type RoteiroSvoVigente } from '../../services/api/roteiroSvoApi';
import { viagensApi } from '../../services/api/viagensApi';
import type { Viagem } from '../../types/viagem';
import {
  pontosVisuaisRoteiroSvo,
  serializarRoteiroSvo,
  validarRoteiroSvo,
  type RoteiroSvo,
} from '../../utils/roteiroSvo';
import { ModalFinalizarViagem } from './ModalFinalizarViagem';

export interface AcessoRoteiroSvo {
  perfil: 'gestao' | 'motorista';
  podeEncerrar?: boolean;
  onEncerrado?: () => void | Promise<void>;
}

type Versao = Awaited<ReturnType<typeof roteiroSvoApi.versoes>>[number];
type Pedido = Awaited<ReturnType<typeof roteiroSvoApi.correcoes>>[number];
type DadosMapa = Pick<RoteiroSvoVigente, 'roteiro' | 'geometria' | 'distanciaMetros' | 'metodo'>;

function RoteiroPublicado({ dados }: { dados: DadosMapa }) {
  const pontos = pontosVisuaisRoteiroSvo(dados.roteiro);
  return (
    <>
      <ol className="list-inside list-decimal space-y-1 text-sm break-words">
        {pontos.map((ponto) => (
          <li key={ponto.id ?? ponto.tipo}>
            {ponto.rotulo} · {ponto.endereco}
            {dados.roteiro.etapas.find((etapa) => etapa.chave === ponto.id)?.realizadaEm &&
              ' (realizada)'}
          </li>
        ))}
      </ol>
      {dados.distanciaMetros !== null ? (
        <p className="text-sm">
          Distância planejada ({dados.metodo === 'OSRM' ? 'rota estimada' : 'aproximação'}):{' '}
          {(dados.distanciaMetros / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km
        </p>
      ) : (
        <p className="text-sm">Estimativa de distância indisponível.</p>
      )}
      {recursoAtivo('mapasSvo') && (
        <VisualizadorRotaMapa
          exibicaoMapa="expansivel"
          pontos={pontos}
          rotaPlanejada={{
            geometria: dados.geometria,
            formatoGeometria: dados.geometria ? 'polyline5' : null,
            distanciaMetros: dados.distanciaMetros,
            metodo: dados.metodo,
          }}
        />
      )}
    </>
  );
}

export function PainelRoteiroSvo({ ordem, acesso }: { ordem: Viagem; acesso: AcessoRoteiroSvo }) {
  const consulta = useRoteiroSvoPorOrdem(ordem.id);
  const dados = consulta.dados;
  const id = dados?.deslocamentoId;
  const gestor = acesso.perfil === 'gestao';
  const podeEditar =
    recursoAtivo('mapasSvo') && (dados?.status === 'PLANEJADO' || dados?.status === 'EM_CURSO');
  const [edicao, setEdicao] = useState<{ base: RoteiroSvoVigente; roteiro: RoteiroSvo } | null>(
    null,
  );
  const [edicaoAnterior, setEdicaoAnterior] = useState<RoteiroSvo | null>(null);
  const [texto, setTexto] = useState('');
  const [pedidoId, setPedidoId] = useState('');
  const [versoes, setVersoes] = useState<Versao[]>([]);
  const [versaoAberta, setVersaoAberta] = useState<number | null>(null);
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [revisaoConsultas, setRevisaoConsultas] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  const [erroConsultas, setErroConsultas] = useState<string | null>(null);
  const [mensagem, setMensagem] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [conflito, setConflito] = useState(false);
  const envio = useRef(false);
  const [encerrando, setEncerrando] = useState(false);

  useEffect(() => {
    if (!id) return;
    let ativo = true;
    const carregar = async () => {
      setErroConsultas(null);
      const [historico, correcoes] = await Promise.allSettled([
        gestor ? roteiroSvoApi.versoes(id) : Promise.resolve([]),
        roteiroSvoApi.correcoes(id),
      ]);
      if (!ativo) return;
      if (historico.status === 'fulfilled') setVersoes(historico.value);
      if (correcoes.status === 'fulfilled') setPedidos(correcoes.value);
      const falhas = [historico, correcoes].flatMap((resultado) =>
        resultado.status === 'rejected' ? [mensagemDeErro(resultado.reason)] : [],
      );
      if (falhas.length) setErroConsultas(falhas.join(' '));
    };
    void carregar();
    return () => {
      ativo = false;
    };
  }, [id, gestor, revisaoConsultas]);

  async function registrar(acao: 'publicar' | 'solicitar' | 'recusar') {
    if (!dados || !podeEditar || envio.current || conflito) return;
    const justificativa = texto.trim();
    if (justificativa.length < 3) {
      setErro('Informe pelo menos 3 caracteres.');
      return;
    }
    if (acao === 'publicar' && (!edicao || validarRoteiroSvo(edicao.roteiro).length)) {
      setErro('Revise os campos do roteiro antes de publicar.');
      return;
    }
    envio.current = true;
    setSalvando(true);
    setErro(null);
    setMensagem('');
    try {
      if (acao === 'publicar' && edicao) {
        const revisao = {
          versao: edicao.base.versao,
          justificativa,
          roteiro: serializarRoteiroSvo(edicao.roteiro),
        };
        if (pedidoId)
          await roteiroSvoApi.decidirCorrecao(dados.deslocamentoId, Number(pedidoId), {
            status: 'ATENDIDA',
            revisao,
          });
        else await roteiroSvoApi.publicar(dados.deslocamentoId, revisao);
        setEdicao(null);
        setEdicaoAnterior(null);
        consulta.recarregar();
      } else if (acao === 'recusar') {
        await roteiroSvoApi.decidirCorrecao(dados.deslocamentoId, Number(pedidoId), {
          status: 'RECUSADA',
          justificativa,
        });
      } else {
        await roteiroSvoApi.solicitarCorrecao(dados.deslocamentoId, dados.versao, justificativa);
      }
      setTexto('');
      setPedidoId('');
      setMensagem(
        acao === 'publicar'
          ? 'Revisão publicada.'
          : acao === 'recusar'
            ? 'Pedido recusado.'
            : 'Pedido de correção enviado.',
      );
      setRevisaoConsultas((atual) => atual + 1);
    } catch (error) {
      setErro(mensagemDeErro(error));
      if (error instanceof ApiError && error.status === 409) {
        setConflito(true);
        consulta.recarregar();
        setRevisaoConsultas((atual) => atual + 1);
      }
    } finally {
      envio.current = false;
      setSalvando(false);
    }
  }

  if (!dados && !edicao && !erro && !consulta.erro) {
    return consulta.carregando && recursoAtivo('mapasSvo') ? (
      <p role="status">Consultando roteiro SVO…</p>
    ) : null;
  }

  const encerramento = dados?.encerramento;
  const encerramentoPendente = dados?.status === 'EM_CURSO' && encerramento != null;
  const podeEncerrar = encerramentoPendente && acesso.podeEncerrar === true;
  const retorno = dados?.roteiro.retornarOrigem
    ? dados.roteiro.origem
    : dados?.roteiro.destinoFinal;
  const pedidosPendentes = pedidos.filter((pedido) => pedido.status === 'PENDENTE');
  const podeDecidir = pedidosPendentes.some((pedido) => String(pedido.id) === pedidoId);

  return (
    <section aria-label="Roteiro compartilhado SVO" className="min-w-0 space-y-3">
      <h3 className="font-semibold">Roteiro compartilhado SVO</h3>
      {mensagem && <Alert tone="success">{mensagem}</Alert>}
      {erro && <Alert tone="danger">{erro}</Alert>}
      {consulta.erro && (
        <Alert tone="danger">
          {consulta.erro}{' '}
          <Button type="button" variant="outline" onClick={consulta.recarregar}>
            Consultar roteiro novamente
          </Button>
        </Alert>
      )}
      {erroConsultas && (
        <Alert tone="danger">
          {erroConsultas}{' '}
          <Button
            type="button"
            variant="outline"
            onClick={() => setRevisaoConsultas((atual) => atual + 1)}
          >
            Atualizar histórico e pedidos
          </Button>
        </Alert>
      )}
      {dados && (
        <>
          <p className="text-sm">
            Versão publicada {dados.versao}
            {dados.versaoSaida != null && ` · Saída registrada na versão ${dados.versaoSaida}`}
          </p>
          <p className="text-sm">
            {dados.status === 'EM_CURSO'
              ? encerramentoPendente
                ? 'Ordens concluídas ou canceladas. Encerramento físico pendente.'
                : 'Deslocamento físico em curso.'
              : dados.status === 'CONCLUIDO'
                ? 'Deslocamento físico encerrado.'
                : dados.status === 'CANCELADO'
                  ? 'Deslocamento cancelado.'
                  : 'Deslocamento planejado.'}
          </p>
          {dados.status === 'EM_CURSO' && retorno && (
            <p className="text-sm break-words">Local de encerramento: {retorno.endereco}</p>
          )}
          {podeEncerrar && (
            <Button type="button" onClick={() => setEncerrando(true)}>
              Registrar encerramento físico
            </Button>
          )}
          {encerrando && podeEncerrar && encerramento && retorno && (
            <ModalFinalizarViagem
              key={encerramento.ordemReferenciaId}
              viagem={{
                ...ordem,
                origem: dados.roteiro.origem.endereco,
                destino: retorno.endereco,
              }}
              encerramento={{
                ...encerramento,
                deslocamentoId: dados.deslocamentoId,
                versao: dados.versao,
              }}
              compacto={!gestor}
              onClose={() => setEncerrando(false)}
              onReconciliarOperacao={async (contexto, signal) => {
                const atual = await roteiroSvoApi.porOrdem(ordem.id);
                if (signal.aborted) return { ...contexto, status: 'INDETERMINADO' };
                consulta.recarregar();
                if (!atual) return { ...contexto, status: 'INDETERMINADO' };
                if (atual.deslocamentoId !== dados.deslocamentoId) {
                  setEncerrando(false);
                  return {
                    ...contexto,
                    versao: atual.versao,
                    deslocamentoId: atual.deslocamentoId,
                    status: 'OBSOLETO',
                  };
                }
                if (atual.status === 'CONCLUIDO' || atual.status === 'CANCELADO')
                  setEncerrando(false);
                return {
                  ...contexto,
                  versao: atual.versao,
                  deslocamentoId: atual.deslocamentoId,
                  status:
                    atual.status === 'CONCLUIDO'
                      ? 'CONCLUIDO'
                      : atual.status === 'CANCELADO'
                        ? 'OBSOLETO'
                        : atual.status === 'EM_CURSO'
                          ? 'PENDENTE'
                          : 'INDETERMINADO',
                };
              }}
              onSalvar={async (km, evidenciaId, marcoGps) => {
                if (marcoGps) {
                  await viagensApi.finalizarDeslocamentoSvo(
                    dados.deslocamentoId,
                    km,
                    evidenciaId,
                    marcoGps,
                  );
                } else {
                  await viagensApi.finalizarDeslocamentoSvo(dados.deslocamentoId, km, evidenciaId);
                }
                setEncerrando(false);
                setMensagem('Deslocamento físico encerrado.');
                consulta.recarregar();
                void acesso.onEncerrado?.();
              }}
            />
          )}
          {!edicao && <RoteiroPublicado dados={dados} />}
        </>
      )}
      {gestor && versoes.length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer font-medium">Versões publicadas</summary>
          <Select
            label="Versão para consultar"
            value={versaoAberta ?? ''}
            onChange={(e) => setVersaoAberta(Number(e.target.value) || null)}
          >
            <option value="">Selecione</option>
            {versoes.map((v) => (
              <option value={v.versao} key={v.versao}>
                Versão {v.versao}
              </option>
            ))}
          </Select>
          {versoes
            .filter((v) => v.versao === versaoAberta)
            .map((v) => (
              <div key={v.versao} className="space-y-2">
                <p className="text-sm break-words">{v.justificativa}</p>
                <RoteiroPublicado dados={v.snapshot} />
              </div>
            ))}
        </details>
      )}
      {pedidos.length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer font-medium">Pedidos de correção</summary>
          <ul className="space-y-2 text-sm break-words">
            {pedidos.map((pedido) => (
              <li key={pedido.id}>
                Pedido #{pedido.id} · versão {pedido.versao_solicitada} ·{' '}
                {pedido.status.toLowerCase()}
                <br />
                {pedido.motivo}
                {pedido.justificativa_decisao && <p>Decisão: {pedido.justificativa_decisao}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {conflito && (
        <Alert tone="warning">
          {edicao ? 'Sua edição foi preservada.' : 'Seu texto foi preservado.'}{' '}
          {consulta.carregando
            ? 'Consultando o roteiro publicado…'
            : dados
              ? `Versão publicada: ${dados.versao}.`
              : 'Consulte novamente o roteiro publicado.'}
          {dados && (
            <>
              {edicao && (
                <details>
                  <summary className="cursor-pointer">Comparar com a versão publicada</summary>
                  <RoteiroPublicado dados={dados} />
                </details>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (
                    edicao &&
                    (dados.deslocamentoId !== edicao.base.deslocamentoId ||
                      dados.versao !== edicao.base.versao ||
                      dados.status !== edicao.base.status ||
                      dados.roteiro.etapas.some(
                        (e, i) => e.realizadaEm !== edicao.base.roteiro.etapas[i]?.realizadaEm,
                      ))
                  ) {
                    setEdicaoAnterior(edicao.roteiro);
                    setEdicao({ base: dados, roteiro: dados.roteiro });
                  }
                  if (!podeDecidir) setPedidoId('');
                  setConflito(false);
                  setErro(null);
                }}
              >
                {edicao
                  ? 'Usar versão publicada como base'
                  : `Continuar com a versão ${dados.versao}`}
              </Button>
            </>
          )}
        </Alert>
      )}
      {gestor && podeEditar && !edicao && dados && (
        <Button
          type="button"
          variant="outline"
          disabled={conflito}
          onClick={() => setEdicao({ base: dados, roteiro: dados.roteiro })}
        >
          Editar roteiro publicado
        </Button>
      )}
      {edicaoAnterior && (
        <details className="space-y-2">
          <summary className="cursor-pointer">Consultar a edição anterior</summary>
          <ol className="list-inside list-decimal text-sm break-words">
            {pontosVisuaisRoteiroSvo(edicaoAnterior).map((ponto) => (
              <li key={ponto.id ?? ponto.tipo}>
                {ponto.rotulo} · {ponto.endereco}
                {ponto.coordenadas &&
                  ` (${ponto.coordenadas.latitude}, ${ponto.coordenadas.longitude})`}
              </li>
            ))}
          </ol>
        </details>
      )}
      {edicao && (
        <EditorRoteiroSvo
          roteiro={edicao.roteiro}
          onChange={(roteiro) => setEdicao({ ...edicao, roteiro })}
          chaveRegistro={`${edicao.base.deslocamentoId}-${edicao.base.versao}`}
          etapasRealizadas={
            new Set(edicao.base.roteiro.etapas.filter((e) => e.realizadaEm).map((e) => e.id))
          }
          origemBloqueada={edicao.base.status === 'EM_CURSO'}
          desabilitado={salvando || conflito || !podeEditar}
          problemas={validarRoteiroSvo(edicao.roteiro)}
        />
      )}
      {(podeEditar || conflito) && (!gestor || edicao || pedidosPendentes.length > 0) && (
        <fieldset className="min-w-0 space-y-2" disabled={salvando}>
          {gestor && pedidosPendentes.length > 0 && (
            <Select
              label="Pedido de correção"
              value={pedidoId}
              onChange={(e) => setPedidoId(e.target.value)}
            >
              <option value="">Selecione um pedido</option>
              {pedidosPendentes.map((p) => (
                <option key={p.id} value={p.id}>
                  Pedido #{p.id}
                </option>
              ))}
            </Select>
          )}
          {(!gestor || edicao || podeDecidir) && (
            <Textarea
              maxLength={500}
              value={texto}
              label={gestor ? 'Justificativa' : 'Motivo da correção'}
              onChange={(e) => setTexto(e.target.value)}
            />
          )}
          <div className="flex flex-wrap gap-2">
            {!gestor && (
              <Button
                type="button"
                disabled={conflito || !podeEditar}
                onClick={() => void registrar('solicitar')}
              >
                Solicitar correção
              </Button>
            )}
            {edicao && (
              <Button
                type="button"
                disabled={conflito || !podeEditar || Boolean(pedidoId && !podeDecidir)}
                onClick={() => void registrar('publicar')}
              >
                {pedidoId ? 'Atender pedido e publicar revisão' : 'Publicar revisão'}
              </Button>
            )}
            {gestor && podeDecidir && (
              <Button
                type="button"
                variant="outline"
                disabled={conflito || !podeEditar}
                onClick={() => void registrar('recusar')}
              >
                Recusar pedido
              </Button>
            )}
          </div>
        </fieldset>
      )}
    </section>
  );
}
