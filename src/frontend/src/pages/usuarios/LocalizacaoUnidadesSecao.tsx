import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, MapPinOff } from 'lucide-react';
import { SeletorLocalMapa } from '../../components/mapas/SeletorLocalMapa';
import { Alert, Badge, Button, Card, ConfirmDialog } from '../../components/ui';
import { ApiError } from '../../services/api/http';
import { unidadesApi } from '../../services/api/unidadesApi';
import type { CoordenadaMapa } from '../../types/mapa';
import {
  CODIGO_CONFLITO_VERSAO_LOCALIZACAO,
  LABELS_TIPO_UNIDADE,
  type AtualizarLocalizacaoUnidade,
  type LocalizacaoUnidade,
} from '../../types/unidade';
import { coordenadasIguais } from '../../utils/localizacaoMapa';
import { usePermissao } from '../../utils/permissoes';

interface Props {
  /** Reaproveita o feedback (sucesso/erro) da página de usuários. */
  onFeedback: (mensagem: string, isError?: boolean) => void;
}

const TAMANHO_MINIMO_ENDERECO = 3;

function mensagemDeErro(erro: unknown, padrao: string): string {
  if (erro instanceof ApiError) {
    if (erro.status === 403) return 'Você não tem permissão para alterar a localização das unidades.';
    if (erro.status === 404) return 'Unidade não encontrada.';
    if (erro.status === 400 || erro.status === 422) return `Dados inválidos: ${erro.mensagemCompleta}`;
    return erro.mensagemCompleta;
  }
  return padrao;
}

function coordenadasDe(loc: LocalizacaoUnidade): CoordenadaMapa | null {
  return loc.latitude !== null && loc.longitude !== null
    ? { latitude: loc.latitude, longitude: loc.longitude }
    : null;
}

function formatarCoordenadas(c: CoordenadaMapa): string {
  return `${c.latitude.toFixed(6)}, ${c.longitude.toFixed(6)}`;
}

/** Monta só o que mudou. Latitude e longitude sempre viajam juntas (regra do backend). */
function montarAlteracoes(
  atual: LocalizacaoUnidade,
  endereco: string,
  coordenadas: CoordenadaMapa | null,
): Omit<AtualizarLocalizacaoUnidade, 'versao_esperada'> {
  const dados: Omit<AtualizarLocalizacaoUnidade, 'versao_esperada'> = {};
  if (endereco.trim() !== (atual.endereco ?? '')) dados.endereco = endereco.trim();
  if (!coordenadasIguais(coordenadas, coordenadasDe(atual))) {
    dados.latitude = coordenadas ? coordenadas.latitude : null;
    dados.longitude = coordenadas ? coordenadas.longitude : null;
  }
  return dados;
}

interface CartaoProps {
  localizacao: LocalizacaoUnidade;
  onAtualizada: (nova: LocalizacaoUnidade) => void;
  onFeedback: Props['onFeedback'];
}

function CartaoLocalizacao({ localizacao, onAtualizada, onFeedback }: CartaoProps) {
  const [endereco, setEndereco] = useState(localizacao.endereco ?? '');
  const [coordenadas, setCoordenadas] = useState<CoordenadaMapa | null>(coordenadasDe(localizacao));
  const [salvando, setSalvando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [conflito, setConflito] = useState(false);

  const alteracoes = useMemo(
    () => montarAlteracoes(localizacao, endereco, coordenadas),
    [localizacao, endereco, coordenadas],
  );
  const houveMudanca = Object.keys(alteracoes).length > 0;
  const enderecoCurto = endereco.trim().length < TAMANHO_MINIMO_ENDERECO;
  const semLocalizacao = localizacao.latitude === null || localizacao.longitude === null;
  const removeCoordenadas = alteracoes.latitude === null;

  const descartar = () => {
    setEndereco(localizacao.endereco ?? '');
    setCoordenadas(coordenadasDe(localizacao));
    setErro(null);
  };

  const recarregarAtual = async () => {
    try {
      const atual = await unidadesApi.buscarLocalizacao(localizacao.id);
      // Descarta a edição local: o formulário volta a refletir o que está salvo agora
      setEndereco(atual.endereco ?? '');
      setCoordenadas(coordenadasDe(atual));
      setConflito(false);
      setErro(null);
      onAtualizada(atual);
    } catch (e) {
      setErro(mensagemDeErro(e, 'Não foi possível recarregar a localização atual.'));
    }
  };

  const salvar = async () => {
    setSalvando(true);
    setErro(null);
    try {
      const atualizada = await unidadesApi.atualizarLocalizacao(localizacao.id, {
        ...alteracoes,
        versao_esperada: localizacao.versao_localizacao,
      });
      setConflito(false);
      onAtualizada(atualizada);
      onFeedback(`Localização da unidade "${localizacao.nome}" atualizada com sucesso.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.codigo === CODIGO_CONFLITO_VERSAO_LOCALIZACAO) {
        setConflito(true);
        setErro(null);
      } else {
        const mensagem = mensagemDeErro(e, 'Não foi possível salvar a localização.');
        setErro(mensagem);
        onFeedback(mensagem, true);
      }
    } finally {
      setSalvando(false);
      setConfirmando(false);
    }
  };

  const idSeletor = `localizacao-unidade-${localizacao.id}`;

  return (
    <div className="grid gap-3 rounded-md border border-slate-200 px-4 py-3.5">
      <div className="flex items-center gap-2">
        <span className="font-bold text-slate-900">{localizacao.nome}</span>
        <Badge tone="neutral">{LABELS_TIPO_UNIDADE[localizacao.tipo] ?? localizacao.tipo}</Badge>
        <span className="ml-auto text-xs text-slate-500">Versão {localizacao.versao_localizacao}</span>
      </div>

      {semLocalizacao && (
        <div className="flex items-center gap-2 text-[0.8125rem] font-semibold text-amber-700">
          <MapPinOff size={16} className="shrink-0" aria-hidden="true" />
          Localização oficial ainda não cadastrada. Informe o endereço ou marque o ponto no mapa.
        </div>
      )}

      {conflito && (
        <Alert tone="warning" title="Esta localização foi alterada por outra pessoa">
          <div className="grid gap-2">
            <span>
              Recarregue a localização atual antes de editar de novo. Suas alterações não salvas serão
              descartadas.
            </span>
            <div>
              <Button size="sm" variant="ghost" onClick={recarregarAtual}>
                Recarregar localização atual
              </Button>
            </div>
          </div>
        </Alert>
      )}

      {erro && <Alert tone="danger">{erro}</Alert>}

      {/* `key` com a versão: após salvar ou recarregar, o seletor reinicia com os dados novos */}
      <SeletorLocalMapa
        key={`${localizacao.id}-${localizacao.versao_localizacao}`}
        id={idSeletor}
        label={`Endereço da unidade ${localizacao.nome}`}
        valor={endereco}
        coordenadas={coordenadas}
        onChange={(valor, coords) => {
          setEndereco(valor);
          setCoordenadas(coords);
        }}
        exibicaoMapa="aberto"
        exibirAtalhosUnidades={false}
        maxLength={255}
        desabilitado={salvando || conflito}
        erro={houveMudanca && enderecoCurto ? `Informe ao menos ${TAMANHO_MINIMO_ENDERECO} caracteres.` : undefined}
        dica={
          coordenadas
            ? `Coordenadas: ${formatarCoordenadas(coordenadas)}`
            : 'Sem coordenadas: o ponto não aparece no mapa até ser marcado.'
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={!houveMudanca || enderecoCurto || salvando || conflito}
          onClick={() => setConfirmando(true)}
        >
          Salvar localização
        </Button>
        <Button size="sm" variant="ghost" disabled={!houveMudanca || salvando} onClick={descartar}>
          Descartar alterações
        </Button>
      </div>

      <ConfirmDialog
        isOpen={confirmando}
        title="Confirmar nova localização"
        description={
          `Alterar a localização oficial da unidade "${localizacao.nome}"? ` +
          'Ela é usada nos atalhos de unidade das solicitações e viagens.' +
          (removeCoordenadas ? ' As coordenadas atuais serão removidas, porque nenhum ponto foi marcado.' : '')
        }
        confirmLabel="Sim, salvar"
        cancelLabel="Cancelar"
        variant={removeCoordenadas ? 'danger' : 'primary'}
        isLoading={salvando}
        onConfirm={salvar}
        onClose={() => setConfirmando(false)}
      />
    </div>
  );
}

/**
 * Seção administrativa (SCRUM-279): corrige endereço e coordenadas institucionais das unidades.
 * Consome GET/PATCH /unidades/:id/localizacao (SCRUM-278) e o seletor de mapa (SCRUM-277).
 */
export function LocalizacaoUnidadesSecao({ onFeedback }: Props) {
  const { pode } = usePermissao();
  const permitido = pode('unidades.editarLocalizacao');

  const [localizacoes, setLocalizacoes] = useState<LocalizacaoUnidade[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErroCarga(null);
    try {
      const unidades = await unidadesApi.listarOpcoes();
      setLocalizacoes(await Promise.all(unidades.map((u) => unidadesApi.buscarLocalizacao(u.id))));
    } catch (e) {
      setErroCarga(mensagemDeErro(e, 'Não foi possível carregar a localização das unidades.'));
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    if (permitido) carregar();
  }, [permitido, carregar]);

  if (!permitido) return null;

  const substituir = (nova: LocalizacaoUnidade) =>
    setLocalizacoes((lista) => lista.map((l) => (l.id === nova.id ? nova : l)));

  return (
    <Card>
      <div className="border-b border-slate-200 px-5 py-4">
        <div className="text-base font-bold text-slate-900">Localização das unidades</div>
        <div className="mt-1 text-xs text-slate-500">
          Endereço e coordenadas oficiais de cada unidade. Use o mapa ou digite o endereço manualmente.
        </div>
      </div>

      <div className="grid gap-4 px-5 py-4">
        {carregando && <div className="text-slate-500">Carregando localização das unidades...</div>}

        {!carregando && erroCarga && (
          <div className="flex flex-wrap items-center gap-2 text-rose-700">
            <AlertCircle size={18} className="shrink-0" />
            <span className="text-sm font-semibold">{erroCarga}</span>
            <Button variant="ghost" size="sm" onClick={carregar}>
              Tentar novamente
            </Button>
          </div>
        )}

        {!carregando && !erroCarga && localizacoes.length === 0 && (
          <div className="text-slate-500">Nenhuma unidade cadastrada.</div>
        )}

        {!carregando &&
          !erroCarga &&
          localizacoes.map((l) => (
            <CartaoLocalizacao key={l.id} localizacao={l} onAtualizada={substituir} onFeedback={onFeedback} />
          ))}
      </div>
    </Card>
  );
}
