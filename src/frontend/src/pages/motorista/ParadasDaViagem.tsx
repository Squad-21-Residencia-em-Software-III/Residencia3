import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, MapPin, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Card, Textarea, type BadgeTone } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro } from '../../services/api/http';
import {
  MENSAGENS_DECISAO_PARADA,
  capturarPosicaoAtual,
  paradasAdministrativasApi,
  type DecisaoParada,
} from '../../services/api/paradasAdministrativasApi';
import {
  roteiroAdministrativoApi,
  type EstadoParadaAdm,
  type ParadaRoteiroAdm,
  type RoteiroAdministrativo,
} from '../../services/api/roteiroAdministrativoApi';
import type { Viagem } from '../../types/viagem';
import { BOTAO_GRANDE } from './comuns';
import { NavegacaoExterna } from './NavegacaoExterna';

// Paradas da viagem administrativa em andamento, na área do motorista (SCRUM-286, APIs da 281 e da 285).
// - A próxima parada pendente tem navegação e as duas decisões: "Cheguei" (com a localização do aparelho,
//   que o servidor valida como checkpoint da 288) e "Não passei" (com motivo obrigatório).
// - Uma decisão que não chegou ao servidor fica pendente, com a mesma chave: reenviar não duplica.
// - Nada é confirmado na tela antes da resposta do servidor. No SVO não há confirmação automática.

const LIMITE_MOTIVO = 500;

const ESTADO: Record<EstadoParadaAdm, { texto: string; tom: BadgeTone }> = {
  PENDENTE: { texto: 'Pendente', tom: 'neutral' },
  REALIZADA: { texto: 'Realizada', tom: 'success' },
  NAO_REALIZADA: { texto: 'Não realizada', tom: 'warning' },
};

export function paradasNoCartao(viagem: Pick<Viagem, 'tipo_operacao' | 'status'>): boolean {
  return viagem.tipo_operacao === 'ADMINISTRATIVA' && viagem.status === 'EM_ANDAMENTO' && recursoAtivo('multiplasParadas');
}

type Tentativa = { paradaId: number; numero: number; versaoRoteiro: number; chave: string } & DecisaoParada;
type Aviso = { tom: 'success' | 'warning' | 'danger' | 'info'; texto: string } | null;

/** Falha de transporte ou do servidor: a decisão pode ou não ter sido gravada, então fica pendente. */
const resultadoIncerto = (erro: unknown) =>
  !(erro instanceof ApiError) || erro.status === 0 || erro.status === 408 || erro.status >= 500;

export function ParadasDaViagem({ viagem }: { viagem: Viagem }) {
  const idTitulo = useId();
  const idMotivo = useId();
  const [roteiro, setRoteiro] = useState<RoteiroAdministrativo | null>(null);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [desligado, setDesligado] = useState(false);
  const [fase, setFase] = useState<'ocioso' | 'gps' | 'enviando'>('ocioso');
  const [pendente, setPendente] = useState<Tentativa | null>(null);
  const [aviso, setAviso] = useState<Aviso>(null);
  const [pedindoMotivo, setPedindoMotivo] = useState(false);
  const [motivo, setMotivo] = useState('');
  const trava = useRef(false);
  const carga = useRef<AbortController | null>(null);

  const carregar = useCallback(async () => {
    carga.current?.abort();
    const controle = new AbortController();
    carga.current = controle;
    try {
      const atual = await roteiroAdministrativoApi.consultar(viagem.solicitacao_id, controle.signal);
      if (controle.signal.aborted) return;
      setRoteiro(atual);
      setErroCarga(null);
    } catch (erro) {
      if (controle.signal.aborted || (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)) return;
      if (erro instanceof ApiError && erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO') setDesligado(true);
      else setErroCarga(mensagemDeErro(erro));
    }
  }, [viagem.solicitacao_id]);

  useEffect(() => {
    void carregar();
    return () => carga.current?.abort();
  }, [carregar]);

  if (desligado || (roteiro && roteiro.paradas.length === 0)) return null;

  const paradas = roteiro?.paradas ?? [];
  const indiceProxima = paradas.findIndex((p) => p.estado === 'PENDENTE');
  const proxima: ParadaRoteiroAdm | undefined = paradas[indiceProxima];
  const decididas = paradas.filter((p) => p.estado !== 'PENDENTE').length;
  const ocupado = fase !== 'ocioso';

  async function enviar(tentativa: Tentativa) {
    if (trava.current) return;
    trava.current = true;
    setFase('enviando');
    setAviso(null);
    try {
      const decisao: DecisaoParada = tentativa.decisao === 'REALIZADA'
        ? { decisao: 'REALIZADA', gps: tentativa.gps }
        : { decisao: 'NAO_REALIZADA', motivo: tentativa.motivo };
      await paradasAdministrativasApi.decidir(viagem.id, tentativa.paradaId, {
        versaoRoteiro: tentativa.versaoRoteiro,
        chaveIdempotencia: tentativa.chave,
        ...decisao,
      });
      setPendente(null);
      setPedindoMotivo(false);
      setMotivo('');
      setAviso({
        tom: 'success',
        texto: tentativa.decisao === 'REALIZADA'
          ? `Parada ${tentativa.numero} registrada como realizada.`
          : `Parada ${tentativa.numero} registrada como não realizada.`,
      });
      await carregar();
    } catch (erro) {
      if (resultadoIncerto(erro)) {
        setPendente(tentativa);
        setAviso({ tom: 'warning', texto: 'Sem confirmação do servidor: a decisão ainda não aparece como registrada. Tente enviar de novo quando houver conexão.' });
      } else {
        setPendente(null);
        const codigo = erro instanceof ApiError ? erro.codigo : undefined;
        setAviso({ tom: 'danger', texto: (codigo && MENSAGENS_DECISAO_PARADA[codigo]) || mensagemDeErro(erro) });
        if (erro instanceof ApiError && erro.status === 409) await carregar();
      }
    } finally {
      trava.current = false;
      setFase('ocioso');
    }
  }

  async function cheguei() {
    if (!roteiro || !proxima || trava.current || pendente) return;
    setFase('gps');
    setAviso({ tom: 'info', texto: 'Obtendo a localização do aparelho…' });
    try {
      const gps = await capturarPosicaoAtual();
      setFase('ocioso');
      await enviar({
        paradaId: proxima.id, numero: indiceProxima + 1, versaoRoteiro: roteiro.versaoRoteiro,
        chave: crypto.randomUUID(), decisao: 'REALIZADA', gps,
      });
    } catch (erro) {
      setFase('ocioso');
      setAviso({ tom: 'danger', texto: erro instanceof Error ? erro.message : 'Não foi possível obter a localização.' });
    }
  }

  async function naoPassei() {
    if (!roteiro || !proxima || trava.current || pendente) return;
    const texto = motivo.trim();
    if (!texto) {
      setAviso({ tom: 'danger', texto: 'Explique por que a parada não foi feita.' });
      document.getElementById(idMotivo)?.focus();
      return;
    }
    await enviar({
      paradaId: proxima.id, numero: indiceProxima + 1, versaoRoteiro: roteiro.versaoRoteiro,
      chave: crypto.randomUUID(), decisao: 'NAO_REALIZADA', motivo: texto,
    });
  }

  return (
    <Card className="px-4 py-3">
      <section aria-labelledby={idTitulo} className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 id={idTitulo} className="m-0 font-display text-base font-bold text-text">Paradas</h3>
          {roteiro && <span className="text-sm text-neutral">{decididas} de {paradas.length} registradas</span>}
        </div>

        {!roteiro && !erroCarga && <p className="m-0 text-sm text-neutral">Carregando as paradas…</p>}
        {erroCarga && (
          <Alert tone="warning">
            <span>Não foi possível carregar as paradas: {erroCarga}</span>
            <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void carregar()}>
              Tentar novamente
            </Button>
          </Alert>
        )}

        {roteiro && (
          <ol className="m-0 list-none space-y-1.5 p-0">
            {paradas.map((p, i) => (
              <li key={p.id} className="flex items-start gap-2 text-sm" aria-current={p === proxima ? 'step' : undefined}>
                <span className="w-5 shrink-0 font-semibold text-text-strong">{i + 1}.</span>
                <span className="min-w-0 flex-1 wrap-anywhere text-text">
                  {p.endereco}
                  {p === proxima && <span className="ml-1 font-semibold text-primary">(próxima)</span>}
                </span>
                <Badge tone={ESTADO[p.estado].tom}>{ESTADO[p.estado].texto}</Badge>
              </li>
            ))}
          </ol>
        )}

        {aviso && <Alert tone={aviso.tom}>{aviso.texto}</Alert>}

        {pendente && (
          <Button type="button" className={BOTAO_GRANDE} disabled={ocupado} onClick={() => void enviar(pendente)}>
            {fase === 'enviando' ? 'Enviando…' : `Enviar de novo a parada ${pendente.numero}`}
          </Button>
        )}

        {roteiro && proxima && !pendente && (
          <div className="space-y-2">
            <NavegacaoExterna
              destino={{ endereco: proxima.endereco, coordenadas: proxima.coordenadas }}
              rotulo={`Parada ${indiceProxima + 1}`}
              className="flex-wrap"
            />
            {!pedindoMotivo ? (
              <>
                <Button type="button" className={BOTAO_GRANDE} disabled={ocupado} aria-busy={ocupado} onClick={() => void cheguei()}>
                  <CheckCircle2 size={20} aria-hidden="true" />
                  {fase === 'gps' ? 'Obtendo localização…' : fase === 'enviando' ? 'Registrando…' : `Cheguei na parada ${indiceProxima + 1}`}
                </Button>
                <Button type="button" variant="ghost" className="w-full" disabled={ocupado} onClick={() => { setPedindoMotivo(true); setAviso(null); }}>
                  <XCircle size={18} aria-hidden="true" /> Não passei por esta parada
                </Button>
              </>
            ) : (
              <div className="space-y-2">
                <Textarea
                  id={idMotivo}
                  label="Por que a parada não foi feita? *"
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  maxLength={LIMITE_MOTIVO}
                  rows={2}
                  disabled={ocupado}
                  autoFocus
                />
                <div className="flex gap-2">
                  <Button type="button" variant="ghost" className="flex-1" disabled={ocupado} onClick={() => { setPedindoMotivo(false); setMotivo(''); setAviso(null); }}>
                    Voltar
                  </Button>
                  <Button type="button" className="flex-1" disabled={ocupado} onClick={() => void naoPassei()}>
                    {fase === 'enviando' ? 'Registrando…' : 'Registrar não realizada'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {roteiro && !proxima && (
          <p className="m-0 flex items-center gap-1.5 text-sm text-success">
            <MapPin size={16} aria-hidden="true" /> Todas as paradas foram registradas. Siga para o destino final.
          </p>
        )}
      </section>
    </Card>
  );
}
