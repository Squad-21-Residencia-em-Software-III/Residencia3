import { recursoAtivo } from '../../config/recursosBackend';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  Building2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Loader2,
  Map as MapIcon,
  MapPin,
  Search,
  X,
} from 'lucide-react';
import { CENTRO_PADRAO_SERGIPE, type VisaoInicialMapa } from '../../config/mapas';
import { ApiError, CODIGO_CANCELADO } from '../../services/api/http';
import { mapasApi } from '../../services/api/mapasApi';
import type {
  CoordenadaMapa,
  EnderecoMapa,
  LocalSelecionado,
  OperacaoMapa,
  OrigemLocalSelecionado,
  UnidadeInstitucional,
} from '../../types/mapa';
import { cn } from '../../utils/cn';
import {
  UNIDADES_INSTITUCIONAIS,
  aplicarMascaraCepSeAplicavel,
  arredondarCoordenada,
  consultaTextoValidaParaBusca,
  coordenadasIguais,
  coordenadaForaDeSergipe,
  determinarForaDeSergipe,
  extrairCepValido,
  formatarEnderecoMapa,
} from '../../utils/localizacaoMapa';
import { MapaBase } from './MapaBase';

export type ExibicaoMapa = 'expansivel' | 'aberto';
export type ExibicaoCoordenadas = 'recolhidas' | 'abertas';

/** Texto que é só o rótulo "latitude, longitude" gerado pelo próprio seletor. */
const MAX_CANDIDATOS_PONTO = 3;
type EnderecoComPonto = EnderecoMapa & { coordenadas: CoordenadaMapa };
const ROTULO_SO_COORDENADAS = /^[+-]?\d+(?:\.\d+)?, [+-]?\d+(?:\.\d+)?$/;

/** Estado do seletor que o formulário pai precisa conhecer antes de salvar (SCRUM-279). */
export interface PendenciaSeletorLocal {
  /** Consulta de ponto no mapa, GPS ou geocodificação reversa ainda em andamento. */
  processando: boolean;
  /** Latitude/longitude digitadas que ainda não foram confirmadas (ou apagadas sem confirmar). */
  coordenadasPendentes: boolean;
}

export interface SeletorLocalMapaProps {
  id?: string;
  /** Identifica o registro quando o mesmo seletor é reutilizado pelo formulário. */
  maxLength?: number;
  chaveRegistro?: string | number;
  label?: string;
  placeholder?: string;
  /** Endereço textual controlado pelo formulário pai. */
  valor: string;
  /** Coordenadas controladas (null quando apenas texto manual). */
  coordenadas?: CoordenadaMapa | null;
  /** Disparado sempre que o endereço ou as coordenadas mudam. */
  onChange: (valor: string, coordenadas: CoordenadaMapa | null) => void;
  /** Disparado apenas quando o usuário confirma um ponto (busca, CEP, atalho, mapa ou GPS). */
  onSelecaoConfirmada?: (local: LocalSelecionado) => void;
  operacao?: OperacaoMapa;
  modoPublico?: boolean;
  /**
   * `aberto`: mapa visível desde o início (Portal Público, Gestão de Unidades).
   * `expansivel`: mapa recolhido por padrão sob botão "Abrir mapa" (Triagem, Solicitações, Agendamentos).
   */
  exibicaoMapa?: ExibicaoMapa;
  /**
   * `recolhidas`: latitude e longitude ficam sob "Informar coordenadas manualmente" (formulários operacionais).
   * `abertas`: campos visíveis desde o início (Gestão de Unidades, onde a coordenada oficial é conferida).
   * Default: `abertas` com `preservarLocalizacaoInstitucional`, senão `recolhidas`.
   */
  exibicaoCoordenadas?: ExibicaoCoordenadas;
  /** Default: `true` no modo interno e `false` no `modoPublico`. */
  exibirAtalhosUnidades?: boolean;
  /** Default: `true`. */
  exibirBotaoGps?: boolean;
  /**
   * Edição institucional: se a consulta reversa falhar ou vier vazia, mantém o texto atual em vez de
   * preencher o endereço com "latitude, longitude". Default `false` (comportamento dos demais formulários).
   */
  preservarTextoSemEndereco?: boolean;
  preservarLocalizacaoInstitucional?: boolean;
  /** Avisa o pai quando há consulta em andamento ou coordenadas digitadas ainda não confirmadas. */
  onPendenciaChange?: (pendencia: PendenciaSeletorLocal) => void;
  alturaMapa?: string;
  desabilitado?: boolean;
  obrigatorio?: boolean;
  erro?: string;
  dica?: string;
  /** Modo compacto: acopla ícones de GPS/Mapa ao input, esconde coordenadas no mapa e mostra atalhos só quando focado. */
  compacto?: boolean;
  className?: string;
}

const DEBOUNCE_BUSCA_MS = 400;
const ZOOM_SELECAO = 16;

function useExpansaoSuave(aberto: boolean, duracaoMs = 300) {
  const [montado, setMontado] = useState(aberto);
  const [visivel, setVisivel] = useState(aberto);

  useEffect(() => {
    if (aberto) {
      setMontado(true);
      let segundoFrame: number | undefined;
      const primeiroFrame = requestAnimationFrame(() => {
        segundoFrame = requestAnimationFrame(() => {
          setVisivel(true);
        });
      });
      return () => {
        cancelAnimationFrame(primeiroFrame);
        if (segundoFrame !== undefined) cancelAnimationFrame(segundoFrame);
      };
    }
    setVisivel(false);
    const timer = setTimeout(() => {
      setMontado(false);
    }, duracaoMs);
    return () => clearTimeout(timer);
  }, [aberto, duracaoMs]);

  return { montado, visivel };
}

type AvisoStatus = {
  tom: 'info' | 'alerta';
  texto: string;
};

type CoordenadasDigitadas = Record<keyof CoordenadaMapa, string>;

function lerCoordenada(texto: string, limite: number): number | null {
  const decimal = texto.trim().replace(',', '.');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(decimal)) return null;
  const valor = Number(decimal);
  return Number.isFinite(valor) && Math.abs(valor) <= limite ? valor : null;
}

function mensagemErroBusca(erro: unknown): AvisoStatus | null {
  if (erro instanceof ApiError) {
    if (erro.codigo === CODIGO_CANCELADO) return null;
    if (erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO') {
      return {
        tom: 'info',
        texto:
          'Busca automática de endereço indisponível no momento. Você pode preencher o endereço manualmente.',
      };
    }
    if (erro.status === 429) {
      return {
        tom: 'alerta',
        texto:
          'Muitas consultas em sequência. Aguarde alguns segundos ou continue informando o endereço manualmente.',
      };
    }
    if (erro.status === 503 || erro.status === 0) {
      return {
        tom: 'alerta',
        texto:
          'Serviço de busca temporariamente indisponível. Continue informando o endereço manualmente.',
      };
    }
    return { tom: 'alerta', texto: erro.mensagemCompleta };
  }
  return {
    tom: 'alerta',
    texto: 'Não foi possível consultar o endereço agora. Continue informando manualmente.',
  };
}

function mensagemErroGps(codigo: number): string {
  if (codigo === 1) {
    return 'Permissão de localização negada. Ative o GPS no navegador ou digite o endereço manualmente.';
  }
  if (codigo === 2) {
    return 'Não foi possível determinar sua localização agora. Tente novamente ou informe o endereço manualmente.';
  }
  if (codigo === 3) {
    return 'A obtenção do GPS excedeu o tempo limite. Tente novamente ou informe o endereço manualmente.';
  }
  return 'Não foi possível obter sua localização. Informe o endereço manualmente.';
}

export function SeletorLocalMapa({
  id,
  maxLength,
  chaveRegistro,
  label = 'Endereço / Localização',
  placeholder,
  valor,
  coordenadas = null,
  onChange,
  onSelecaoConfirmada,
  operacao = 'ADM',
  modoPublico = false,
  exibicaoMapa = 'expansivel',
  exibicaoCoordenadas,
  exibirAtalhosUnidades,
  exibirBotaoGps = true,
  preservarTextoSemEndereco = false,
  preservarLocalizacaoInstitucional = false,
  onPendenciaChange,
  alturaMapa = '260px',
  desabilitado = false,
  obrigatorio = false,
  erro,
  dica,
  compacto = false,
  className,
}: SeletorLocalMapaProps) {
  const autoId = useId();
  const inputId = id ?? `seletor-local-${autoId}`;
  const listaId = `${inputId}-sugestoes`;
  const mapasAtivos = modoPublico
    ? recursoAtivo('portalSvo') && recursoAtivo('mapasSvo')
    : recursoAtivo(operacao === 'SVO' ? 'mapasSvo' : 'mapasInternos');
  const mostrarAtalhos = mapasAtivos && !modoPublico && (exibirAtalhosUnidades ?? true);
  // SCRUM-327: o texto longo (446 px) era cortado no campo (~200 px) em qualquer largura de tela.
  // O placeholder fica curto e o exemplo completo continua no title (passar o mouse).
  const placeholderEfetivo =
    placeholder ??
    (compacto && mapasAtivos && exibicaoMapa === 'expansivel'
      ? 'Digite endereço, CEP ou clique em Mapa →'
      : modoPublico
        ? 'CEP ou endereço'
        : 'Endereço ou CEP');
  const dicaEfetiva = placeholder ??
    (modoPublico
      ? 'Digite o CEP (ex.: 49015-110) ou informe o endereço manualmente'
      : 'Digite um endereço ou CEP (ex.: Av. Tancredo Neves ou 49015-110)');

  const [mapaIndisponivel, setMapaIndisponivel] = useState(false);
  const [mapaExpandido, setMapaExpandido] = useState(exibicaoMapa === 'aberto');
  const [buscando, setBuscando] = useState(false);
  const [buscandoUnidade, setBuscandoUnidade] = useState<UnidadeInstitucional | null>(null);
  const [buscandoGps, setBuscandoGps] = useState(false);
  const [buscandoReverso, setBuscandoReverso] = useState(false);
  const [coordenadasAbertas, setCoordenadasAbertas] = useState(
    (exibicaoCoordenadas ?? (preservarLocalizacaoInstitucional ? 'abertas' : 'recolhidas')) === 'abertas',
  );
  const expansaoMapa = useExpansaoSuave(mapasAtivos && mapaExpandido, 300);
  const expansaoCoordenadas = useExpansaoSuave(mapasAtivos && coordenadasAbertas, 260);
  /**
   * Ponto confirmado mantendo o texto digitado ("LACEN - portão dos fundos"): guarda o endereço que o
   * mapa achou nesse ponto (ou null, quando não deu para conferir) para mostrar o que vai para a rota.
   */
  const [pontoComTextoMantido, setPontoComTextoMantido] = useState<{ endereco: EnderecoMapa | null } | null>(null);
  /** Lugares achados para o texto ao sair do campo. São só propostas: nada é gravado sem a pessoa escolher. */
  const [candidatosPonto, setCandidatosPonto] = useState<EnderecoComPonto[] | null>(null);
  const textoEditadoRef = useRef(false);
  /** Debounce agendado ou busca de sugestões em andamento para o texto atual. */
  const buscaTextoPendenteRef = useRef(false);
  /** A pessoa saiu do campo com a busca pendente: mostrar os candidatos quando ela responder. */
  const aguardandoCandidatosRef = useRef(false);
  const [sugestoes, setSugestoes] = useState<EnderecoMapa[]>([]);
  const [dropdownAberto, setDropdownAberto] = useState(false);
  const [indiceAtivo, setIndiceAtivo] = useState(-1);
  const [aviso, setAviso] = useState<AvisoStatus | null>(null);
  const [foraDeSergipe, setForaDeSergipe] = useState<boolean>(
    coordenadas ? coordenadaForaDeSergipe(coordenadas) : false,
  );
  const [confirmouForaDeSergipe, setConfirmouForaDeSergipe] = useState(false);
  const [coordenadasDigitadas, setCoordenadasDigitadas] = useState<CoordenadasDigitadas | null>(null);
  const [erroCoordenadas, setErroCoordenadas] = useState<string | null>(null);
  const [centroControlado, setCentroControlado] = useState<Partial<VisaoInicialMapa> | null>(
    coordenadas
      ? { latitude: coordenadas.latitude, longitude: coordenadas.longitude, zoom: ZOOM_SELECAO }
      : null,
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const enderecoRef = useRef<HTMLInputElement>(null);
  const confirmarCoordenadasRef = useRef<HTMLButtonElement>(null);
  const debounceRef = useRef<number | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const intencaoRef = useRef(0);
  const ultimaEmissao = useRef<{
    chaveRegistro: string | number | undefined;
    valor: string;
    coordenadas: CoordenadaMapa | null;
  } | null>(null);
  const latitude = coordenadas?.latitude;
  const longitude = coordenadas?.longitude;
  const camposCoordenadas = coordenadasDigitadas ?? {
    latitude: latitude?.toString() ?? '',
    longitude: longitude?.toString() ?? '',
  };
  const idErroCoordenadas = `${inputId}-erro-coordenadas`;
  const valorRef = useRef(valor);
  valorRef.current = valor;
  const preservarTextoRef = useRef(preservarTextoSemEndereco);
  preservarTextoRef.current = preservarTextoSemEndereco;
  const onPendenciaRef = useRef(onPendenciaChange);
  onPendenciaRef.current = onPendenciaChange;

  const processando = buscandoReverso || buscandoGps;
  const idRegiaoCoordenadas = `${inputId}-coordenadas`;
  const coordenadasPendentes = (() => {
    if (!coordenadasDigitadas) return false;
    const lat = coordenadasDigitadas.latitude.trim();
    const lon = coordenadasDigitadas.longitude.trim();
    if (!lat && !lon) return coordenadas !== null;
    const latNum = lerCoordenada(lat, 90);
    const lonNum = lerCoordenada(lon, 180);
    if (latNum === null || lonNum === null) return true;
    return !coordenadasIguais(
      { latitude: arredondarCoordenada(latNum), longitude: arredondarCoordenada(lonNum) },
      coordenadas,
    );
  })();

  useEffect(() => {
    onPendenciaRef.current?.({ processando, coordenadasPendentes });
  }, [processando, coordenadasPendentes]);

  const invalidarIntencao = useCallback(() => {
    intencaoRef.current += 1;
    window.clearTimeout(debounceRef.current);
    abortRef.current?.abort();
    abortRef.current = null;
    buscaTextoPendenteRef.current = false;
    aguardandoCandidatosRef.current = false;
  }, []);

  const iniciarIntencao = useCallback((manterDigitadas = false) => {
    invalidarIntencao();
    setBuscando(false);
    setBuscandoUnidade(null);
    setBuscandoGps(false);
    setBuscandoReverso(false);
    setSugestoes([]);
    setDropdownAberto(false);
    setIndiceAtivo(-1);
    setAviso(null);
    setCandidatosPonto(null);
    // Digitar novas coordenadas não apaga o resumo do ponto que ainda está valendo.
    if (!manterDigitadas) {
      setCoordenadasDigitadas(null);
      setPontoComTextoMantido(null);
    }
    setErroCoordenadas(null);
    return intencaoRef.current;
  }, [invalidarIntencao]);

  const publicarMudanca = useCallback((texto: string, coords: CoordenadaMapa | null) => {
    ultimaEmissao.current = { chaveRegistro, valor: texto, coordenadas: coords };
    onChange(texto, coords);
  }, [chaveRegistro, onChange]);

  useEffect(() => {
    if (exibicaoMapa === 'aberto') setMapaExpandido(true);
  }, [exibicaoMapa]);

  // Sem mapa (WebGL indisponível), as coordenadas digitadas são o caminho para marcar o ponto.
  useEffect(() => {
    if (mapaIndisponivel) setCoordenadasAbertas(true);
  }, [mapaIndisponivel]);

  useLayoutEffect(() => {
    const emissao = ultimaEmissao.current;
    ultimaEmissao.current = null;
    if (emissao && emissao.chaveRegistro === chaveRegistro && emissao.valor === valor &&
        emissao.coordenadas?.latitude === latitude &&
        emissao.coordenadas?.longitude === longitude) return;
    textoEditadoRef.current = false;
    iniciarIntencao();
    const ponto = latitude !== undefined && longitude !== undefined ? { latitude, longitude } : null;
    setCentroControlado(ponto ? { ...ponto, zoom: ZOOM_SELECAO } : null);
    setForaDeSergipe(ponto ? coordenadaForaDeSergipe(ponto) : false);
    setConfirmouForaDeSergipe(false);
  }, [valor, latitude, longitude, chaveRegistro, iniciarIntencao]);

  useLayoutEffect(() => {
    iniciarIntencao();
    return invalidarIntencao;
  }, [desabilitado, mapasAtivos, modoPublico, operacao, iniciarIntencao, invalidarIntencao]);

  useEffect(() => {
    const aoClicarFora = (evento: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(evento.target as Node)) {
        setDropdownAberto(false);
        setIndiceAtivo(-1);
      }
    };
    document.addEventListener('mousedown', aoClicarFora);
    return () => document.removeEventListener('mousedown', aoClicarFora);
  }, []);

  const confirmarSelecao = useCallback(
    (endereco: EnderecoMapa, origem: OrigemLocalSelecionado, textoAlternativo?: string) => {
      const nomeUnidade = endereco.fonte === 'unidade'
        ? UNIDADES_INSTITUCIONAIS.find((unidade) => unidade.codigo === valorRef.current.trim().toUpperCase())?.nomeCompleto
        : undefined;
      const textoFormatado = formatarEnderecoMapa(endereco) || textoAlternativo || nomeUnidade ||
        (endereco.coordenadas && endereco.fonte !== 'unidade' ? [endereco.coordenadas.latitude, endereco.coordenadas.longitude].join(', ') : '');
      const coords = endereco.coordenadas
        ? {
            latitude: arredondarCoordenada(endereco.coordenadas.latitude),
            longitude: arredondarCoordenada(endereco.coordenadas.longitude),
          }
        : preservarLocalizacaoInstitucional ? coordenadas ?? null : null;
      const fora = preservarLocalizacaoInstitucional && !endereco.coordenadas && coords
        ? coordenadaForaDeSergipe(coords)
        : determinarForaDeSergipe({ ...endereco, coordenadas: coords });

      textoEditadoRef.current = false;
      setPontoComTextoMantido(null);
      setCandidatosPonto(null);
      setDropdownAberto(false);
      setSugestoes([]);
      setIndiceAtivo(-1);
      setForaDeSergipe(fora === true);
      setConfirmouForaDeSergipe(false);

      setCentroControlado(coords ? { ...coords, zoom: ZOOM_SELECAO } : null);

      publicarMudanca(textoFormatado, coords);
      setAviso({ tom: 'info', texto: coords ? 'Endereço e ponto selecionados.' : 'Endereço selecionado, sem coordenadas.' });
      onSelecaoConfirmada?.({
        endereco: textoFormatado,
        coordenadas: coords,
        detalhes: {
          fonte: endereco.fonte,
          logradouro: endereco.logradouro,
          numero: endereco.numero,
          bairro: endereco.bairro,
          municipio: endereco.municipio,
          estado: endereco.estado,
          cep: endereco.cep,
          foraDeSergipe: fora,
        },
        foraDeSergipe: fora,
        origem,
      });
    },
    [publicarMudanca, onSelecaoConfirmada, preservarLocalizacaoInstitucional, coordenadas],
  );

  const mostrarCandidatos = useCallback((resultados: EnderecoMapa[]) => {
    aguardandoCandidatosRef.current = false;
    textoEditadoRef.current = false;
    const candidatos: EnderecoComPonto[] = [];
    for (const item of resultados) {
      if (!item.coordenadas) continue;
      const ponto = {
        latitude: arredondarCoordenada(item.coordenadas.latitude),
        longitude: arredondarCoordenada(item.coordenadas.longitude),
      };
      if (candidatos.some((c) => coordenadasIguais(c.coordenadas, ponto))) continue;
      candidatos.push({ ...item, coordenadas: ponto });
      if (candidatos.length === MAX_CANDIDATOS_PONTO) break;
    }
    if (candidatos.length === 0) {
      setCandidatosPonto(null);
      setAviso({
        tom: 'info',
        texto: 'Não encontramos este endereço no mapa. Você pode seguir só com o texto, escolher uma sugestão, abrir o mapa ou informar as coordenadas.',
      });
      return;
    }
    setCandidatosPonto(candidatos);
    setAviso({
      tom: 'info',
      texto: candidatos.length === 1
        ? 'Encontramos um lugar para este texto. Confira e escolha abaixo se quer usá-lo; nada foi gravado ainda.'
        : `Encontramos ${candidatos.length} lugares para este texto. Escolha abaixo qual usar; nada foi gravado ainda.`,
    });
  }, []);

  const executarBusca = useCallback(
    async (entrada: string, sequencia: number) => {
      if (sequencia !== intencaoRef.current) return;
      const cep = extrairCepValido(entrada);
      if (!cep && (modoPublico || !consultaTextoValidaParaBusca(entrada))) {
        buscaTextoPendenteRef.current = false;
        aguardandoCandidatosRef.current = false;
        setSugestoes([]);
        setDropdownAberto(false);
        setBuscando(false);
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;

      setBuscando(true);
      setAviso(null);

      try {
        const resposta = await mapasApi.buscar({
          ...(cep ? { cep } : { q: entrada }),
          operacao,
          modoPublico,
          signal: controller.signal,
        });

        if (sequencia !== intencaoRef.current) return;

        setSugestoes(resposta.resultados);
        const comFoco = document.activeElement === enderecoRef.current;
        setDropdownAberto(resposta.resultados.length > 0 && comFoco);
        setIndiceAtivo(resposta.resultados.length > 0 ? 0 : -1);
        if (aguardandoCandidatosRef.current) {
          aguardandoCandidatosRef.current = false;
          // Voltou ao campo: a lista de sugestões aberta já resolve; senão, mostra as propostas.
          if (!comFoco) {
            mostrarCandidatos(resposta.resultados);
            return;
          }
        }

        if (resposta.degradado && resposta.resultados.length > 0) {
          setAviso({
            tom: 'info',
            texto:
              'Endereço encontrado pelo CEP sem coordenadas automáticas. Selecione-o para preencher e ajuste o ponto no mapa se desejar.',
          });
        } else if (resposta.resultados.length === 0) {
          setAviso({
            tom: 'info',
            texto: cep
              ? 'CEP não localizado. Você pode informar o endereço manualmente ou marcar o ponto no mapa.'
              : 'Nenhum endereço encontrado. Continue digitando manualmente ou marque o ponto no mapa.',
          });
        }
      } catch (erroCapturado) {
        if (sequencia !== intencaoRef.current) return;
        aguardandoCandidatosRef.current = false;
        const avisoErro = mensagemErroBusca(erroCapturado);
        if (avisoErro) setAviso(avisoErro);
        setSugestoes([]);
        setDropdownAberto(false);
      } finally {
        if (sequencia === intencaoRef.current) {
          buscaTextoPendenteRef.current = false;
          setBuscando(false);
        }
      }
    },
    [modoPublico, operacao, mostrarCandidatos],
  );

  const handleTextoChange = (textoBruto: string) => {
    const sequencia = iniciarIntencao();
    textoEditadoRef.current = true;
    const novoTexto = aplicarMascaraCepSeAplicavel(textoBruto);
    setCentroControlado(null);
    setForaDeSergipe(false);
    setConfirmouForaDeSergipe(false);
    publicarMudanca(novoTexto, preservarLocalizacaoInstitucional ? coordenadas ?? null : null);

    if (!mapasAtivos || desabilitado) return;
    const cep = extrairCepValido(novoTexto);
    if (!cep && (modoPublico || !consultaTextoValidaParaBusca(novoTexto))) return;
    buscaTextoPendenteRef.current = true;
    debounceRef.current = window.setTimeout(() => {
      void executarBusca(novoTexto, sequencia);
    }, DEBOUNCE_BUSCA_MS);
  };

  /**
   * Texto digitado sem escolher sugestão: ao sair do campo, oferece os lugares que a busca de sugestões
   * achou para esse texto. Nada é gravado: a pessoa escolhe um ou segue só com o texto. Não faz consulta
   * própria; se a busca ainda está no debounce ou em andamento, espera a resposta dela.
   * Só depois de edição (nunca ao apenas passar pelo campo), fora do portal público, da edição
   * institucional e de CEP (o CEP já abre sugestões).
   */
  const oferecerPontoPeloTexto = () => {
    if (!textoEditadoRef.current) return;
    const texto = valorRef.current.trim();
    if (!mapasAtivos || desabilitado || modoPublico || coordenadas || preservarLocalizacaoInstitucional ||
        preservarTextoRef.current || !texto || extrairCepValido(texto) || !consultaTextoValidaParaBusca(texto)) {
      textoEditadoRef.current = false;
      return;
    }
    if (buscaTextoPendenteRef.current) {
      aguardandoCandidatosRef.current = true;
      return;
    }
    mostrarCandidatos(sugestoes);
  };

  /** Usa o ponto proposto e mantém o texto que a pessoa escreveu. */
  const usarCandidatoMantendoTexto = (candidato: EnderecoComPonto) => {
    if (desabilitado) return;
    iniciarIntencao();
    textoEditadoRef.current = false;
    const ponto = candidato.coordenadas;
    const fora = determinarForaDeSergipe(candidato);
    setForaDeSergipe(fora === true);
    setConfirmouForaDeSergipe(false);
    setCentroControlado({ ...ponto, zoom: ZOOM_SELECAO });
    publicarMudanca(valorRef.current, ponto);
    onSelecaoConfirmada?.({ endereco: valorRef.current, coordenadas: ponto, foraDeSergipe: fora, origem: 'busca' });
    setPontoComTextoMantido({ endereco: candidato });
    setAviso({ tom: 'info', texto: 'Ponto escolhido. O texto digitado foi mantido.' });
  };

  const usarEndereco = (escolhido: EnderecoMapa) => {
    if (desabilitado) return;
    iniciarIntencao();
    confirmarSelecao(escolhido, 'busca');
  };

  const handleKeyDown = (evento: KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownAberto || sugestoes.length === 0) {
      if (sugestoes.length > 0 && (evento.key === 'ArrowDown' || evento.key === 'ArrowUp')) {
        evento.preventDefault();
        setIndiceAtivo(evento.key === 'ArrowDown' ? 0 : sugestoes.length - 1);
        setDropdownAberto(true);
      } else if (evento.key === 'Escape') {
        setDropdownAberto(false);
      }
      return;
    }

    if (evento.key === 'ArrowDown') {
      evento.preventDefault();
      setIndiceAtivo((atual) => (atual + 1) % sugestoes.length);
    } else if (evento.key === 'ArrowUp') {
      evento.preventDefault();
      setIndiceAtivo((atual) => (atual <= 0 ? sugestoes.length - 1 : atual - 1));
    } else if (evento.key === 'Enter' && indiceAtivo >= 0) {
      evento.preventDefault();
      const escolhido = sugestoes[indiceAtivo];
      if (escolhido && !desabilitado) {
        iniciarIntencao();
        confirmarSelecao(escolhido, extrairCepValido(valor) ? 'cep' : 'busca');
      }
    } else if (evento.key === 'Escape') {
      evento.preventDefault();
      evento.stopPropagation();
      setDropdownAberto(false);
      setIndiceAtivo(-1);
    }
  };

  const consultarPontoNoMapa = useCallback(
    async (pontoBruto: CoordenadaMapa, origem: 'mapa' | 'gps' | 'manual', digitadas?: CoordenadasDigitadas) => {
      if (desabilitado || !mapasAtivos) return;
      const sequencia = iniciarIntencao(digitadas !== undefined);
      textoEditadoRef.current = false;
      const ponto: CoordenadaMapa = {
        latitude: arredondarCoordenada(pontoBruto.latitude),
        longitude: arredondarCoordenada(pontoBruto.longitude),
      };
      // Coordenadas digitadas não apagam o nome que a pessoa escreveu ("LACEN", "Portão 2"...).
      // O endereço encontrado no ponto é oferecido ao lado, com "Usar este endereço".
      const textoAtual = valorRef.current.trim();
      const manterTexto = origem === 'manual' && textoAtual !== '' && !ROTULO_SO_COORDENADAS.test(textoAtual);

      const controller = new AbortController();
      abortRef.current = controller;

      setCentroControlado({
        latitude: ponto.latitude,
        longitude: ponto.longitude,
        zoom: ZOOM_SELECAO,
      });
      setBuscandoReverso(true);
      try {
        const resposta = await mapasApi.reverso({
          lat: ponto.latitude,
          lon: ponto.longitude,
          operacao,
          modoPublico,
          signal: controller.signal,
        });

        if (sequencia !== intencaoRef.current) return;

        const primeiro = resposta.resultados[0];
        if (primeiro && !preservarLocalizacaoInstitucional && !manterTexto) {
          confirmarSelecao({ ...primeiro, coordenadas: ponto }, origem);
          return;
        }

        const fora = coordenadaForaDeSergipe(ponto);
        // Edição institucional: nunca transformar coordenadas em "endereço" oficial
        const textoMantido = preservarTextoRef.current || preservarLocalizacaoInstitucional || manterTexto
          ? valorRef.current
          : [ponto.latitude, ponto.longitude].join(', ');
        if (manterTexto && primeiro && formatarEnderecoMapa(primeiro)) {
          setForaDeSergipe(fora);
          setConfirmouForaDeSergipe(false);
          publicarMudanca(textoMantido, ponto);
          onSelecaoConfirmada?.({ endereco: textoMantido, coordenadas: ponto, foraDeSergipe: fora, origem });
          setPontoComTextoMantido({ endereco: { ...primeiro, coordenadas: ponto } });
          setAviso({ tom: 'info', texto: 'Ponto definido pelas coordenadas. O texto digitado foi mantido.' });
          return;
        }
        setForaDeSergipe(fora);
        setConfirmouForaDeSergipe(false);
        publicarMudanca(textoMantido, ponto);
        onSelecaoConfirmada?.({
          endereco: textoMantido,
          coordenadas: ponto,
          foraDeSergipe: fora,
          origem,
        });
        if (manterTexto) setPontoComTextoMantido({ endereco: null });
        setAviso({
          tom: 'info',
          texto: manterTexto
            ? 'Ponto definido pelas coordenadas. O texto digitado foi mantido; o mapa não achou um endereço para este ponto.'
            : 'Ponto definido. Complete ou ajuste o endereço manualmente se necessário.',
        });
      } catch (erroCapturado) {
        if (sequencia !== intencaoRef.current) return;
        const avisoErro = mensagemErroBusca(erroCapturado);
        if (!avisoErro) return;

        const fora = coordenadaForaDeSergipe(ponto);
        // Edição institucional: nunca transformar coordenadas em "endereço" oficial
        const textoMantido = preservarTextoRef.current || preservarLocalizacaoInstitucional || manterTexto
          ? valorRef.current
          : [ponto.latitude, ponto.longitude].join(', ');
        setForaDeSergipe(fora);
        setConfirmouForaDeSergipe(false);
        publicarMudanca(textoMantido, ponto);
        onSelecaoConfirmada?.({
          endereco: textoMantido,
          coordenadas: ponto,
          foraDeSergipe: fora,
          origem,
        });
        if (manterTexto) setPontoComTextoMantido({ endereco: null });
        setAviso({
          tom: 'info',
          texto: manterTexto
            ? 'Ponto definido pelas coordenadas. O texto digitado foi mantido; não foi possível consultar o endereço deste ponto.'
            : 'Ponto definido, mas não foi possível obter o endereço automaticamente. Informe o endereço manualmente.',
        });
      } finally {
        if (sequencia === intencaoRef.current) {
          setBuscandoReverso(false);
          setCoordenadasDigitadas((atuais) => atuais === digitadas ? null : atuais);
        }
      }
    },
    [confirmarSelecao, desabilitado, iniciarIntencao, mapasAtivos, modoPublico, onSelecaoConfirmada, operacao, publicarMudanca, preservarLocalizacaoInstitucional],
  );

  const handleSelecionarUnidade = async (unidade: UnidadeInstitucional) => {
    if (desabilitado || !mostrarAtalhos) return;
    const sequencia = iniciarIntencao();
    textoEditadoRef.current = false;
    const definicao = UNIDADES_INSTITUCIONAIS.find((item) => item.codigo === unidade);
    const controller = new AbortController();
    abortRef.current = controller;

    setBuscandoUnidade(unidade);
    setAviso(null);
    setDropdownAberto(false);

    try {
      const resposta = await mapasApi.buscar({
        unidade,
        operacao,
        signal: controller.signal,
      });

      if (sequencia !== intencaoRef.current) return;

      const encontrado = resposta.resultados[0];
      if (encontrado) {
        const nomeInstitucional = definicao?.nomeCompleto ?? unidade;
        const enderecoOficial = Boolean(encontrado.logradouro?.trim());
        confirmarSelecao(encontrado, 'unidade', nomeInstitucional);
        if (!encontrado.coordenadas) {
          setAviso({
            tom: 'info',
            texto: `Endereço oficial de ${unidade} selecionado, sem coordenadas cadastradas. Você pode ajustar o ponto no mapa.`,
          });
        } else if (!enderecoOficial) {
          setAviso({
            tom: 'info',
            texto: `Coordenadas oficiais de ${unidade} selecionadas. O endereço oficial ainda não foi cadastrado; o nome foi preenchido em modo manual.`,
          });
        }
      } else {
        const textoUnidade = definicao?.nomeCompleto ?? unidade;
        setForaDeSergipe(false);
        setConfirmouForaDeSergipe(false);
        publicarMudanca(textoUnidade, null);
        setAviso({
          tom: 'info',
          texto: `Coordenadas oficiais de ${unidade} ainda não cadastradas. Nome preenchido em modo manual; você pode ajustar o ponto no mapa.`,
        });
      }
    } catch (erroCapturado) {
      if (sequencia !== intencaoRef.current) return;
      if (erroCapturado instanceof ApiError && erroCapturado.codigo === CODIGO_CANCELADO) return;
      const textoUnidade = definicao?.nomeCompleto ?? unidade;
      setForaDeSergipe(false);
      setConfirmouForaDeSergipe(false);
      publicarMudanca(textoUnidade, null);
      setAviso({
        tom: 'info',
        texto: `Não foi possível consultar as coordenadas de ${unidade}. Nome preenchido em modo manual.`,
      });
    } finally {
      if (sequencia === intencaoRef.current) {
        setBuscandoUnidade(null);
      }
    }
  };

  const handleUsarGps = () => {
    if (desabilitado || !mapasAtivos || buscandoGps) return;
    const sequencia = iniciarIntencao();
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setAviso({
        tom: 'alerta',
        texto: 'Geolocalização não suportada neste navegador. Informe o endereço manualmente.',
      });
      return;
    }

    setBuscandoGps(true);
    setAviso(null);

    navigator.geolocation.getCurrentPosition(
      (posicao) => {
        if (sequencia !== intencaoRef.current) return;
        setBuscandoGps(false);
        const ponto: CoordenadaMapa = {
          latitude: posicao.coords.latitude,
          longitude: posicao.coords.longitude,
        };
        void consultarPontoNoMapa(ponto, 'gps');
      },
      (erroGeo) => {
        if (sequencia !== intencaoRef.current) return;
        setBuscandoGps(false);
        setAviso({ tom: 'alerta', texto: mensagemErroGps(erroGeo.code) });
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  };

  const handleLimparCoordenadas = () => {
    if (desabilitado) return;
    iniciarIntencao();
    textoEditadoRef.current = false;
    setCentroControlado(null);
    setForaDeSergipe(false);
    setConfirmouForaDeSergipe(false);
    const apenasCoordenadas = coordenadas && valor === [coordenadas.latitude, coordenadas.longitude].join(', ');
    publicarMudanca(apenasCoordenadas ? '' : valor, null);
  };

  const handleConfirmarCoordenadas = () => {
    if (desabilitado || !mapasAtivos) return;
    if (!camposCoordenadas.latitude.trim() && !camposCoordenadas.longitude.trim()) {
      handleLimparCoordenadas();
      return;
    }
    const lat = lerCoordenada(camposCoordenadas.latitude, 90);
    const lon = lerCoordenada(camposCoordenadas.longitude, 180);
    if (lat === null || lon === null) {
      setErroCoordenadas('Informe latitude entre −90 e 90 e longitude entre −180 e 180, ou deixe os dois campos vazios.');
      return;
    }
    void consultarPontoNoMapa({ latitude: lat, longitude: lon }, 'manual', coordenadasDigitadas ?? undefined);
  };

  const ativoDescendantId =
    dropdownAberto && indiceAtivo >= 0 ? `${listaId}-opcao-${indiceAtivo}` : undefined;

  useEffect(() => {
    if (ativoDescendantId) document.getElementById(ativoDescendantId)?.scrollIntoView?.({ block: 'nearest' });
  }, [ativoDescendantId]);

  const temGpsCompacto = compacto && mapasAtivos && exibirBotaoGps;
  const temMapaCompacto = compacto && mapasAtivos && exibicaoMapa === 'expansivel';
  const qtdAcoesInternas = (temGpsCompacto ? 1 : 0) + (temMapaCompacto ? 1 : 0);

  return (
    <div
      ref={containerRef}
      className={cn(compacto ? 'flex flex-col gap-1.5' : 'mb-4 flex flex-col gap-2', className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={inputId}
          className={cn(
            'font-display font-semibold',
            compacto ? 'text-xs text-text-muted' : 'text-sm text-text-secondary',
          )}
        >
          {label}
          {obrigatorio && (
            <span className="ml-0.5 text-danger" aria-hidden="true">
              *
            </span>
          )}
        </label>

        <div className="flex flex-wrap items-center gap-2">
          {coordenadas && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-success-bg px-2 py-0.5 text-[0.6875rem] font-medium text-success"
              data-testid="seletor-local-badge-coordenadas"
            >
              <MapPin size={11} aria-hidden="true" />
              Ponto definido
            </span>
          )}
          {!coordenadas && mapasAtivos && valor.trim() !== '' && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-warning-bg px-2 py-0.5 text-[0.6875rem] font-medium text-warning"
              data-testid="seletor-local-badge-sem-ponto"
            >
              Sem ponto no mapa
            </span>
          )}
        </div>
      </div>

      {/* Campo de busca único (CEP ou endereço) + ações */}
      <div className="relative flex flex-wrap items-stretch gap-2">
        <div className="relative min-w-[220px] flex-1">
          {compacto ? (
            <div
              className={cn(
                'flex min-h-[42px] w-full items-center gap-1 rounded-md border-[1.5px] border-control-border bg-surface pr-1.5 pl-3 transition-colors duration-150 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 md:min-h-0',
                desabilitado && 'cursor-not-allowed bg-surface-alt opacity-70',
                erro && 'border-danger focus-within:border-danger focus-within:ring-danger/20',
              )}
            >
              <Search
                size={15}
                className="shrink-0 text-text-subtle"
                aria-hidden="true"
              />
              <input
                ref={enderecoRef}
                id={inputId}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={dropdownAberto}
                aria-controls={dropdownAberto && sugestoes.length > 0 ? listaId : undefined}
                aria-describedby={erro ? inputId + '-erro' : dica ? inputId + '-dica' : undefined}
                aria-activedescendant={ativoDescendantId}
                aria-invalid={erro ? true : undefined}
                aria-required={obrigatorio || undefined}
                value={valor}
                maxLength={maxLength}
                onChange={(evento) => handleTextoChange(evento.target.value)}
                onKeyDown={handleKeyDown}
                onBlur={() => {
                  setDropdownAberto(false);
                  setIndiceAtivo(-1);
                  oferecerPontoPeloTexto();
                }}
                placeholder={placeholderEfetivo}
                title={dicaEfetiva}
                disabled={desabilitado}
                autoComplete="off"
                className="min-w-0 flex-1 border-0 bg-transparent py-2 pl-1.5 font-sans text-sm text-text-secondary outline-none placeholder:text-text-subtle/80 disabled:cursor-not-allowed"
              />
              {(buscando || buscandoReverso) && (
                <Loader2
                  size={15}
                  className="shrink-0 text-primary motion-safe:animate-spin"
                  aria-hidden="true"
                />
              )}
              {qtdAcoesInternas > 0 && (
                <div className="flex shrink-0 items-center gap-1">
                  {temGpsCompacto && (
                    <button
                      type="button"
                      onClick={handleUsarGps}
                      disabled={desabilitado || buscandoGps}
                      title="Usar minha localização"
                      aria-label="Usar minha localização"
                      className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border bg-surface-alt text-text-secondary transition-colors hover:border-primary/50 hover:bg-primary-soft hover:text-primary focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {buscandoGps ? (
                        <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />
                      ) : (
                        <Crosshair size={14} aria-hidden="true" />
                      )}
                    </button>
                  )}
                  {temMapaCompacto && (
                    <button
                      type="button"
                      onClick={() => setMapaExpandido((aberto) => !aberto)}
                      disabled={desabilitado}
                      aria-expanded={mapaExpandido}
                      title={mapaExpandido ? 'Ocultar mapa' : 'Abrir mapa'}
                      aria-label={mapaExpandido ? 'Ocultar mapa' : 'Abrir mapa'}
                      className={cn(
                        'inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50',
                        mapaExpandido
                          ? 'border-primary/50 bg-primary-soft text-primary'
                          : 'border-border bg-surface-alt text-text-secondary hover:border-primary/50 hover:bg-primary-soft hover:text-primary',
                      )}
                    >
                      <MapIcon size={13} aria-hidden="true" />
                      <span>Mapa</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
              <Search
                size={15}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-subtle"
                aria-hidden="true"
              />
              <input
                ref={enderecoRef}
                id={inputId}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={dropdownAberto}
                aria-controls={dropdownAberto && sugestoes.length > 0 ? listaId : undefined}
                aria-describedby={erro ? inputId + '-erro' : dica ? inputId + '-dica' : undefined}
                aria-activedescendant={ativoDescendantId}
                aria-invalid={erro ? true : undefined}
                aria-required={obrigatorio || undefined}
                value={valor}
                maxLength={maxLength}
                onChange={(evento) => handleTextoChange(evento.target.value)}
                onKeyDown={handleKeyDown}
                onBlur={() => {
                  setDropdownAberto(false);
                  setIndiceAtivo(-1);
                  oferecerPontoPeloTexto();
                }}
                placeholder={placeholderEfetivo}
                title={dicaEfetiva}
                disabled={desabilitado}
                autoComplete="off"
                className={cn(
                  'min-h-[42px] w-full rounded-md border-[1.5px] border-control-border bg-surface py-2.5 pr-9 pl-9 font-sans text-sm text-text-secondary transition-colors duration-150 outline-none focus:border-primary focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:bg-surface-alt disabled:opacity-70 md:min-h-0',
                  erro && 'border-danger focus:border-danger',
                )}
              />
              {(buscando || buscandoReverso) && (
                <Loader2
                  size={15}
                  className="absolute top-1/2 right-3 -translate-y-1/2 text-primary motion-safe:animate-spin"
                  aria-hidden="true"
                />
              )}
            </>
          )}

          {/* Lista de sugestões acessível */}
          {dropdownAberto && sugestoes.length > 0 && (
            <ul
              id={listaId}
              role="listbox"
              aria-label="Sugestões de endereço"
              className="absolute top-full right-0 left-0 z-30 mt-1 max-h-60 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg motion-safe:animate-tab-fade"
            >
              {sugestoes.map((item, indice) => {
                const textoOpcao = formatarEnderecoMapa(item) || (item.fonte === 'unidade'
                  ? UNIDADES_INSTITUCIONAIS.find((unidade) => unidade.codigo === valor.trim().toUpperCase())?.nomeCompleto ?? ''
                  : '');
                const selecionado = indice === indiceAtivo;
                const fora = determinarForaDeSergipe(item);
                return (
                  <li
                    key={`${item.fonte}-${textoOpcao}-${indice}`}
                    id={`${listaId}-opcao-${indice}`}
                    role="option"
                    aria-selected={selecionado}
                    onMouseDown={(evento) => evento.preventDefault()}
                    onClick={() => {
                      if (desabilitado) return;
                      iniciarIntencao();
                      confirmarSelecao(item, extrairCepValido(valor) ? 'cep' : 'busca');
                    }}
                    onMouseEnter={() => setIndiceAtivo(indice)}
                    className={cn(
                      'flex cursor-pointer flex-col gap-0.5 rounded-md px-3 py-2 text-left text-sm transition-colors',
                      selecionado
                        ? 'bg-primary-soft text-primary'
                        : 'text-text-secondary hover:bg-surface-alt',
                    )}
                  >
                    <span className="leading-snug font-medium">{textoOpcao}</span>
                    <span className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                      <span>
                        {item.fonte === 'viaCEP'
                          ? 'ViaCEP'
                          : item.fonte === 'unidade'
                            ? 'Unidade FSPH'
                            : 'Mapa'}
                      </span>
                      {!item.coordenadas && <span>· sem coordenadas automáticas</span>}
                      {fora === true && (
                        <span className="font-medium text-warning">· fora de Sergipe</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {!compacto && (
          <div className="flex flex-wrap items-center gap-2">
            {mapasAtivos && exibirBotaoGps && (
              <button
                type="button"
                onClick={handleUsarGps}
                disabled={desabilitado || buscandoGps}
                className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 py-2 text-xs font-semibold text-text-strong transition-colors hover:border-primary/50 hover:bg-primary-soft/60 hover:text-primary disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none md:min-h-0"
              >
                {buscandoGps ? (
                  <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <Crosshair size={14} aria-hidden="true" />
                )}
                <span>Usar minha localização</span>
              </button>
            )}

            {mapasAtivos && exibicaoMapa === 'expansivel' && (
              <button
                type="button"
                onClick={() => setMapaExpandido((aberto) => !aberto)}
                disabled={desabilitado}
                aria-expanded={mapaExpandido}
                className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 py-2 text-xs font-semibold text-text-strong transition-colors hover:border-primary/50 hover:bg-primary-soft/60 hover:text-primary disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none md:min-h-0"
              >
                <MapIcon size={14} aria-hidden="true" />
                <span>{mapaExpandido ? 'Ocultar mapa' : 'Abrir mapa'}</span>
                {mapaExpandido ? (
                  <ChevronUp size={14} aria-hidden="true" />
                ) : (
                  <ChevronDown size={14} aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        )}
      </div>

      {mapasAtivos && !compacto && (
        <div className="flex flex-wrap items-center gap-x-2">
          <button
            type="button"
            aria-expanded={coordenadasAbertas}
            aria-controls={idRegiaoCoordenadas}
            onClick={() => {
              if (coordenadasAbertas && coordenadasDigitadas) {
                // Fechar é desistir da digitação: o ponto confirmado continua como estava.
                iniciarIntencao();
              }
              setCoordenadasAbertas((aberto) => !aberto);
            }}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-md px-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
          >
            {coordenadasAbertas ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            Informar coordenadas manualmente
          </button>
          {coordenadas && !coordenadasAbertas && (
            <span className="text-xs whitespace-nowrap text-text-muted">
              ({coordenadas.latitude}, {coordenadas.longitude})
            </span>
          )}
        </div>
      )}

      {/* Barra compacta abaixo do campo: chips de atalho à esquerda + link Coordenadas à direita */}
      {compacto && mapasAtivos && (
        <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2 pt-0.5">
          {mostrarAtalhos ? (
            <div
              className="flex flex-wrap items-center gap-1.5"
              aria-label="Atalhos de unidades institucionais"
            >
              {UNIDADES_INSTITUCIONAIS.map((unidade) => {
                const carregandoEste = buscandoUnidade === unidade.codigo;
                return (
                  <button
                    key={unidade.codigo}
                    type="button"
                    disabled={desabilitado || carregandoEste}
                    onMouseDown={(evento) => evento.preventDefault()}
                    onClick={() => void handleSelecionarUnidade(unidade.codigo)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-surface-alt px-2 py-0.5 text-[0.6875rem] font-semibold text-text-secondary transition-colors hover:border-primary hover:bg-primary-soft hover:text-primary disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {carregandoEste && (
                      <Loader2 size={11} className="motion-safe:animate-spin" aria-hidden="true" />
                    )}
                    {unidade.rotulo}
                  </button>
                );
              })}
            </div>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            {coordenadas && !coordenadasAbertas && (
              <span className="text-[0.6875rem] whitespace-nowrap text-text-muted">
                ({coordenadas.latitude}, {coordenadas.longitude})
              </span>
            )}
            <button
              type="button"
              aria-expanded={coordenadasAbertas}
              aria-controls={idRegiaoCoordenadas}
              onClick={() => {
                if (coordenadasAbertas && coordenadasDigitadas) {
                  iniciarIntencao();
                }
                setCoordenadasAbertas((aberto) => !aberto);
              }}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 text-[0.6875rem] font-semibold text-primary/85 transition-colors hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
            >
              Coordenadas
              <ChevronDown
                size={12}
                aria-hidden="true"
                className={cn(
                  'transition-transform duration-200 ease-out motion-reduce:transition-none',
                  coordenadasAbertas && 'rotate-180',
                )}
              />
            </button>
          </div>
        </div>
      )}

      {expansaoCoordenadas.montado && (
        <div
          inert={!coordenadasAbertas || undefined}
          aria-hidden={!coordenadasAbertas || undefined}
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-260 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none',
            expansaoCoordenadas.visivel ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
          )}
        >
          <div className="overflow-hidden">
            <fieldset id={idRegiaoCoordenadas} className="min-w-0 rounded-md border border-border p-3" disabled={desabilitado || !coordenadasAbertas}>
          <legend className="px-1 text-sm font-semibold text-text-secondary">Coordenadas opcionais</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(['latitude', 'longitude'] as const).map((campo) => (
              <label key={campo} className="flex min-w-0 flex-col gap-1 text-sm text-text-secondary">
                {campo === 'latitude' ? 'Latitude' : 'Longitude'}
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  maxLength={32}
                  value={camposCoordenadas[campo]}
                  aria-invalid={erroCoordenadas ? true : undefined}
                  aria-describedby={erroCoordenadas ? idErroCoordenadas : undefined}
                  onChange={(evento) => {
                    iniciarIntencao(true);
                    if (buscandoReverso) {
                      setCentroControlado(coordenadas
                        ? { ...coordenadas, zoom: ZOOM_SELECAO }
                        : CENTRO_PADRAO_SERGIPE);
                    }
                    setCoordenadasDigitadas({ ...camposCoordenadas, [campo]: evento.target.value });
                  }}
                  className="min-h-[42px] w-full rounded-md border border-border-strong bg-surface px-2 text-text-strong focus-visible:outline-2 focus-visible:outline-primary"
                />
              </label>
            ))}
          </div>
          {erroCoordenadas && <p id={idErroCoordenadas} role="alert" className="mt-2 text-sm text-danger">{erroCoordenadas}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              ref={confirmarCoordenadasRef}
              onClick={handleConfirmarCoordenadas}
              className="min-h-[42px] rounded-md border border-border-strong bg-surface px-3 py-1 text-sm font-semibold text-text-strong focus-visible:outline-2 focus-visible:outline-primary"
            >
              Confirmar coordenadas
            </button>
            {(coordenadas || coordenadasDigitadas || buscandoReverso) && (
              <button
                type="button"
                onClick={() => {
                  handleLimparCoordenadas();
                  confirmarCoordenadasRef.current?.focus();
                }}
                className="inline-flex min-h-[42px] items-center gap-1 rounded-md px-2 text-sm text-text-secondary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
              >
                <X size={12} aria-hidden="true" />
                Limpar ponto no mapa
              </button>
            )}
          </div>
        </fieldset>
          </div>
        </div>
      )}

      {/* Chips de atalho institucional (HEMOSE / SVO / LACEN) no modo padrão */}
      {!compacto && mostrarAtalhos && (
        <div
          className="flex flex-wrap items-center gap-1.5"
          aria-label="Atalhos de unidades institucionais"
        >
          {!compacto && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-text-muted">
              <Building2 size={12} aria-hidden="true" />
              Atalhos:
            </span>
          )}
          {UNIDADES_INSTITUCIONAIS.map((unidade) => {
            const carregandoEste = buscandoUnidade === unidade.codigo;
            return (
              <button
                key={unidade.codigo}
                type="button"
                disabled={desabilitado || carregandoEste}
                onMouseDown={(evento) => {
                  if (compacto) evento.preventDefault();
                }}
                onClick={() => void handleSelecionarUnidade(unidade.codigo)}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-surface-alt font-semibold text-text-secondary transition-colors hover:border-primary hover:bg-primary-soft hover:text-primary disabled:cursor-not-allowed disabled:opacity-60',
                  compacto ? 'px-2 py-0.5 text-[0.6875rem]' : 'px-2.5 py-1 text-xs',
                )}
              >
                {carregandoEste && (
                  <Loader2 size={11} className="motion-safe:animate-spin" aria-hidden="true" />
                )}
                {unidade.rotulo}
              </button>
            );
          })}
        </div>
      )}

      {/* Aviso de fora de Sergipe (nunca bloqueia o formulário) */}
      {foraDeSergipe && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-lg border border-warning/35 bg-warning-bg p-3 text-xs text-warning"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle
              size={16}
              className="mt-0.5 shrink-0 text-warning"
              aria-hidden="true"
            />
            <p className="leading-relaxed">
              Este endereço aparenta estar <strong>fora de Sergipe</strong>. Verifique se o ponto no
              mapa está correto antes de prosseguir.
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-warning">
            <input
              type="checkbox"
              disabled={desabilitado}
              checked={confirmouForaDeSergipe}
              onChange={(evento) => setConfirmouForaDeSergipe(evento.target.checked)}
              className="h-4 w-4 rounded border-warning/50 text-warning focus:ring-warning"
            />
            <span>Confirmo que o local realmente fica fora de Sergipe</span>
          </label>
        </div>
      )}

      {/* Avisos de status (fallback, degradado, GPS, 429, unidade sem coordenadas) */}
      <p className="sr-only" aria-live="polite">
        {buscando || buscandoUnidade || buscandoGps || buscandoReverso ? 'Consultando localização…' : ''}
      </p>
      <p
        role="status"
        className={!aviso ? 'sr-only' : cn(
            'rounded-md px-3 py-2 text-xs leading-relaxed',
            aviso.tom === 'alerta'
              ? 'border border-warning/30 bg-warning-bg text-warning'
              : 'border border-border bg-surface-alt text-text-strong',
        )}
      >
        {aviso?.texto}
      </p>

      {/* Propostas do texto digitado: só viram ponto se a pessoa escolher */}
      {candidatosPonto && !coordenadas && (
        <div
          role="group"
          aria-label="Lugares encontrados para o texto digitado"
          className="flex flex-col gap-2 rounded-md border border-border bg-surface-alt px-3 py-2 text-xs text-text-secondary"
          data-testid="seletor-local-candidatos-ponto"
        >
          <p className="font-semibold text-text-strong">
            {candidatosPonto.length === 1 ? 'É este o lugar?' : 'Qual destes é o lugar?'}
          </p>
          <ul className="flex flex-col gap-2">
            {candidatosPonto.map((candidato) => {
              const texto = formatarEnderecoMapa(candidato) || [candidato.coordenadas.latitude, candidato.coordenadas.longitude].join(', ');
              return (
                <li key={`${candidato.coordenadas.latitude},${candidato.coordenadas.longitude}`} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{texto}</span>
                  <span className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => usarCandidatoMantendoTexto(candidato)}
                      disabled={desabilitado}
                      aria-label={`Usar este ponto e manter meu texto: ${texto}`}
                      className="min-h-[36px] rounded-md border border-border-strong bg-surface px-2.5 font-semibold text-text-strong hover:border-primary/50 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                    >
                      Usar este ponto e manter meu texto
                    </button>
                    <button
                      type="button"
                      onClick={() => usarEndereco(candidato)}
                      disabled={desabilitado}
                      aria-label={`Usar este endereço: ${texto}`}
                      className="min-h-[36px] rounded-md px-2 font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                    >
                      Usar este endereço
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            onClick={() => { setCandidatosPonto(null); setAviso(null); }}
            className="self-start min-h-[36px] rounded-md px-1 text-text-secondary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
          >
            Nenhum destes, seguir sem ponto
          </button>
        </div>
      )}

      {/* Texto mantido: deixa claro qual ponto vai para a rota e o que o mapa achou nele */}
      {coordenadas && pontoComTextoMantido && (
        <div
          className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-alt px-3 py-2 text-xs text-text-secondary"
          data-testid="seletor-local-resumo-ponto"
        >
          <p>
            Ponto usado na rota: <strong className="font-semibold text-text-strong">{coordenadas.latitude}, {coordenadas.longitude}</strong>
          </p>
          <p>
            {pontoComTextoMantido.endereco && formatarEnderecoMapa(pontoComTextoMantido.endereco)
              ? <>Endereço neste ponto: <strong className="font-semibold">{formatarEnderecoMapa(pontoComTextoMantido.endereco)}</strong></>
              : 'Não foi possível conferir o endereço deste ponto. Confira no mapa ou nas coordenadas.'}
          </p>
          <span className="flex flex-wrap gap-1.5">
            {pontoComTextoMantido.endereco && formatarEnderecoMapa(pontoComTextoMantido.endereco) && (
              <button
                type="button"
                onClick={() => usarEndereco(pontoComTextoMantido.endereco!)}
                disabled={desabilitado}
                className="min-h-[36px] rounded-md border border-border-strong bg-surface px-2.5 font-semibold text-text-strong hover:border-primary/50 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
              >
                Usar este endereço
              </button>
            )}
            {!coordenadasAbertas && (
              <button
                type="button"
                onClick={() => setCoordenadasAbertas(true)}
                className="min-h-[36px] rounded-md px-2 font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
              >
                Ajustar coordenadas
              </button>
            )}
            <button
              type="button"
              onClick={handleLimparCoordenadas}
              disabled={desabilitado}
              className="min-h-[36px] rounded-md px-2 text-text-secondary hover:underline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
            >
              Remover ponto
            </button>
          </span>
        </div>
      )}

      {dica && !erro && <p id={inputId + '-dica'} className="text-xs text-text-muted">{dica}</p>}
      {erro && (
        <p id={inputId + '-erro'} role="alert" className="text-xs font-medium text-danger">
          {erro}
        </p>
      )}

      {/* Mapa interativo com abertura/fechamento suave de altura (0fr <-> 1fr) */}
      {expansaoMapa.montado && (
        <div
          inert={!mapaExpandido || undefined}
          aria-hidden={!mapaExpandido || undefined}
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none',
            expansaoMapa.visivel ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
          )}
        >
          <div className="overflow-hidden">
            <div className="flex flex-col gap-1.5 pt-0.5">
          <MapaBase
            onIndisponivel={() => setMapaIndisponivel(true)}
            onDisponivel={() => setMapaIndisponivel(false)}
            altura={alturaMapa}
            centroInicial={
              coordenadas
                ? {
                    latitude: coordenadas.latitude,
                    longitude: coordenadas.longitude,
                    zoom: ZOOM_SELECAO,
                  }
                : CENTRO_PADRAO_SERGIPE
            }
            centroControlado={centroControlado}
            marcadorPadrao={
              coordenadas
                ? {
                    latitude: coordenadas.latitude,
                    longitude: coordenadas.longitude,
                    titulo: valor || 'Local selecionado',
                  }
                : null
            }
            marcadorArrastavel={!desabilitado}
            onClickMapa={
              desabilitado
                ? undefined
                : (ponto) => {
                    void consultarPontoNoMapa(ponto, 'mapa');
                  }
            }
            onDragEndMarcador={
              desabilitado
                ? undefined
                : (ponto) => {
                    void consultarPontoNoMapa(ponto, 'mapa');
                  }
            }
            tituloAcessivel={`Mapa para seleção de ${label}`}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
            <span>
              {mapaIndisponivel ? 'Informe o endereço no campo de texto ou preencha as coordenadas.'
                : 'Clique no mapa ou arraste o marcador para ajustar o ponto.'}
            </span>
          </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
