import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, Input, Modal, Select } from '../../components/ui';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import { motoristasApi } from '../../services/api/motoristasApi';
import type { AtualizarMotoristaInput, MotoristaDetalhe, MotoristaGravado, UsuarioElegivel } from '../../types/motorista';
import { cn } from '../../utils/cn';
import {
  alternarLetraCategoria,
  categoriaCnhReconhecida,
  cnhVencida,
  combinarCategorias,
  erroCategoriaCnh,
  erroNumeroCnh,
  erroValidadeCnh,
  LETRAS_CATEGORIA_CNH,
  normalizarCnh,
} from '../../utils/cnh';

type Campo = 'usuario_id' | 'numero_cnh' | 'categoria_cnh' | 'validade_cnh';
type Erros = Partial<Record<Campo | 'geral', string>>;

type ModalMotoristaProps = {
  onClose: () => void;
  onSalvo: (motorista: MotoristaGravado) => void;
} & (
  | { modo: 'criar'; motoristaId?: never; /** SCRUM-314: pré-seleciona o usuário vindo do aviso "sem CNH". */ usuarioInicialId?: number }
  | { modo: 'editar'; motoristaId: number; usuarioInicialId?: never }
);

const ROTULO_TIPO = { MOTORISTA_FROTA: 'Frota Administrativa', MOTORISTA_SVO: 'SVO' } as const;
const CAMPOS: Campo[] = ['usuario_id', 'numero_cnh', 'categoria_cnh', 'validade_cnh'];

/** Erros do servidor no campo certo: validação (detalhes[].campo) e conflitos 409 por código. */
function errosDaApi(erro: unknown): Erros {
  if (!(erro instanceof ApiError)) return { geral: mensagemDeErro(erro) };
  if (erro.codigo === 'CNH_DUPLICADA') return { numero_cnh: erro.message };
  if (erro.codigo === 'MOTORISTA_JA_CADASTRADO' || erro.codigo === 'USUARIO_NAO_ELEGIVEL') {
    return { usuario_id: erro.message };
  }
  const erros: Erros = {};
  for (const detalhe of erro.detalhes) {
    const campo = CAMPOS.find((c) => c === detalhe.campo);
    if (campo && !erros[campo]) erros[campo] = detalhe.mensagem;
  }
  return Object.keys(erros).length ? erros : { geral: erro.message };
}

export function ModalMotorista(props: ModalMotoristaProps) {
  return <FormularioMotorista key={props.motoristaId ?? 'criar'} {...props} />;
}

function FormularioMotorista({ modo, motoristaId, usuarioInicialId, onClose, onSalvo }: ModalMotoristaProps) {
  const idCategorias = useId();
  const gravacao = useRef(false);
  const montado = useRef(false);
  const [carga, setCarga] = useState<'carregando' | 'pronta' | 'falhou'>('carregando');
  const [tentativa, setTentativa] = useState(0);
  const [salvando, setSalvando] = useState(false);
  const [elegiveis, setElegiveis] = useState<UsuarioElegivel[]>([]);
  const [original, setOriginal] = useState<MotoristaDetalhe | null>(null);
  const [usuarioId, setUsuarioId] = useState('');
  const [cnh, setCnh] = useState('');
  const [letras, setLetras] = useState<string[]>([]);
  const [categoriaConfirmada, setCategoriaConfirmada] = useState(false);
  const [validade, setValidade] = useState('');
  const [erros, setErros] = useState<Erros>({});

  useLayoutEffect(() => {
    montado.current = true;
    return () => { montado.current = false; };
  }, []);

  useEffect(() => {
    const consulta = new AbortController();
    const timeout = window.setTimeout(() => {
      consulta.abort();
      setErros({ geral: 'O carregamento demorou mais que o esperado. Tente novamente.' });
      setCarga('falhou');
    }, 15_000);

    async function carregar() {
      try {
        if (modo === 'criar') {
          const lista = await motoristasApi.listarUsuariosElegiveis(consulta.signal);
          if (consulta.signal.aborted) return;
          if (!Array.isArray(lista)) throw new Error('Não foi possível carregar os usuários elegíveis.');
          setElegiveis(lista);
          if (usuarioInicialId != null && lista.some((u) => u.id === usuarioInicialId)) {
            setUsuarioId(String(usuarioInicialId));
          }
        } else {
          const detalhe = await motoristasApi.buscar(motoristaId, consulta.signal);
          if (consulta.signal.aborted) return;
          if (detalhe?.id !== motoristaId || !detalhe.versao_cnh) {
            throw new Error('Não foi possível confirmar o cadastro selecionado.');
          }
          setOriginal(detalhe);
          setCnh(detalhe.numero_cnh);
          setLetras(categoriaCnhReconhecida(detalhe.categoria_cnh)?.split('') ?? []);
          setValidade(detalhe.validade_cnh);
        }
        setCarga('pronta');
      } catch (erro) {
        if (!consulta.signal.aborted) {
          setErros({ geral: mensagemDeErro(erro) });
          setCarga('falhou');
        }
      } finally {
        window.clearTimeout(timeout);
      }
    }

    void carregar();
    return () => {
      consulta.abort();
      window.clearTimeout(timeout);
    };
  }, [modo, motoristaId, usuarioInicialId, tentativa]);

  const limparFormulario = () => {
    setOriginal(null);
    setElegiveis([]);
    setUsuarioId('');
    setCnh('');
    setLetras([]);
    setCategoriaConfirmada(false);
    setValidade('');
  };

  const recarregar = () => {
    limparFormulario();
    setErros({});
    setCarga('carregando');
    setTentativa((anterior) => anterior + 1);
  };

  const carregando = carga === 'carregando';
  const bloqueado = carga !== 'pronta' || salvando || (modo === 'editar' && !original);
  const categoria = combinarCategorias(letras);
  const categoriaReconhecida = original && categoriaCnhReconhecida(original.categoria_cnh);
  const usuarioSelecionado = elegiveis.find((u) => String(u.id) === usuarioId);
  const vencida = !erroValidadeCnh(validade) && cnhVencida(validade);

  const alternarLetra = (letra: string) => {
    setCategoriaConfirmada(true);
    setLetras((atuais) => alternarLetraCategoria(atuais, letra));
  };

  const fechar = () => {
    if (!gravacao.current) onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (gravacao.current || bloqueado) return;

    const campos: AtualizarMotoristaInput = {};
    const numero = normalizarCnh(cnh);
    if (!original || numero !== normalizarCnh(original.numero_cnh)) campos.numero_cnh = numero;
    if (!original || (categoriaConfirmada && categoria !== original.categoria_cnh)) campos.categoria_cnh = categoria;
    if (!original || validade !== original.validade_cnh) campos.validade_cnh = validade;

    const novos: Erros = {};
    if (modo === 'criar' && !usuarioSelecionado) novos.usuario_id = 'Selecione o usuário motorista.';
    if (campos.numero_cnh !== undefined) {
      const erro = erroNumeroCnh(campos.numero_cnh);
      if (erro) novos.numero_cnh = erro;
    }
    if (campos.categoria_cnh !== undefined) {
      const erro = erroCategoriaCnh(campos.categoria_cnh);
      if (erro) novos.categoria_cnh = erro;
    }
    if (campos.validade_cnh !== undefined) {
      const erro = erroValidadeCnh(campos.validade_cnh);
      if (erro) novos.validade_cnh = erro;
    }
    if (!Object.keys(campos).length) novos.geral = 'Nenhuma alteração para salvar.';
    setErros(novos);
    if (Object.keys(novos).length) return;

    gravacao.current = true;
    setSalvando(true);
    let salvo: MotoristaGravado;
    try {
      if (modo === 'criar') {
        salvo = await motoristasApi.criar({
          usuario_id: Number(usuarioId),
          numero_cnh: numero,
          categoria_cnh: categoria,
          validade_cnh: validade,
        });
      } else {
        if (!original) return;
        salvo = await motoristasApi.atualizar(motoristaId, campos, original.versao_cnh);
      }
    } catch (erro) {
      if (!montado.current) return;
      if (erro instanceof ApiError && (erro.status === 401 || erro.status === 403 || erro.status === 404 || erro.codigo === 'CNH_DESATUALIZADA')) {
        limparFormulario();
        setCarga('falhou');
      }
      setErros(errosDaApi(erro));
      return;
    } finally {
      gravacao.current = false;
      if (montado.current) setSalvando(false);
    }
    if (!montado.current) return;
    onClose();
    onSalvo(salvo);
  };

  const titulo = modo === 'criar' ? 'Cadastrar Motorista' : 'Editar CNH do Motorista';

  const tipoExibido =
    modo === 'criar'
      ? usuarioSelecionado
        ? ROTULO_TIPO[usuarioSelecionado.perfil]
        : ''
      : original
        ? ROTULO_TIPO[original.tipo_motorista === 'SVO' ? 'MOTORISTA_SVO' : 'MOTORISTA_FROTA']
        : '';

  // Mantém o diálogo fora do contêiner animado da aba, inclusive com o Modal anterior ao PR #247.
  return createPortal(
    <Modal title={titulo} onClose={fechar} maxWidth="560px" bloquearFechamento={salvando} fecharComEscape={false}>
      {carregando && <p role="status">Carregando cadastro de motorista…</p>}
      {salvando && <p role="status">Salvando dados da CNH…</p>}
      {erros.geral && <Alert tone="danger" className="mb-3">{erros.geral}</Alert>}
      {carga === 'falhou' && (
        <Button type="button" variant="outline" onClick={recarregar} className="mb-3">
          Tentar novamente
        </Button>
      )}
      <form onSubmit={handleSubmit} noValidate aria-busy={carregando || salvando} className="grid gap-4">


        {/* Motorista (usuário existente) e tipo derivado do perfil */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {modo === 'criar' ? (
            <Select
              label="Usuário motorista *"
              value={usuarioId}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setUsuarioId(e.target.value)}
              erro={erros.usuario_id}
              descricao={
                carga === 'pronta' && elegiveis.length === 0
                  ? 'Nenhum usuário motorista sem cadastro. Crie o usuário com perfil de motorista primeiro.'
                  : undefined
              }
              disabled={bloqueado}
              required
            >
              <option value="">{carregando ? 'Carregando...' : 'Selecione'}</option>
              {elegiveis.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.nome}
                </option>
              ))}
            </Select>
          ) : (
            <Input label="Motorista" value={original?.nome ?? ''} placeholder={carregando ? 'Carregando...' : undefined} disabled />
          )}
          <Input
            label="Tipo de motorista"
            value={tipoExibido}
            placeholder="Definido pelo perfil do usuário"
            descricao={modo === 'criar' ? 'Vem do perfil do usuário selecionado.' : undefined}
            disabled
          />
        </div>

        {/* Número e validade */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Número da CNH *"
            placeholder="11 dígitos"
            inputMode="numeric"
            autoComplete="off"
            value={cnh}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setCnh(e.target.value)}
            erro={erros.numero_cnh}
            descricao="Zeros à esquerda são mantidos. Pontos, hífens e espaços são ignorados."
            disabled={bloqueado}
            required
          />
          <Input
            label="Validade da CNH *"
            type="date"
            min="2000-01-01"
            max="2099-12-31"
            value={validade}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setValidade(e.target.value)}
            erro={erros.validade_cnh}
            disabled={bloqueado}
            required
          />
        </div>

        {original && erroNumeroCnh(cnh) && normalizarCnh(cnh) === normalizarCnh(original.numero_cnh) && (
          <Alert tone="warning">O número legado está fora do formato. Você pode corrigir outros campos e manter o número para revisão.</Alert>
        )}

        {original && erroValidadeCnh(validade) && validade === original.validade_cnh && (
          <Alert tone="warning">A validade legada está fora do padrão. Revise a data quando for possível confirmá-la.</Alert>
        )}

        {vencida && !erros.validade_cnh && (
          <Alert tone="warning">Esta CNH está vencida. O registro pode ser salvo, mas aparecerá como vencido.</Alert>
        )}

        {/* Categorias */}
        <fieldset disabled={bloqueado}
          className="m-0 flex flex-col gap-1.5 border-0 p-0"
          aria-describedby={erros.categoria_cnh ? `${idCategorias}-dica ${idCategorias}-erro` : `${idCategorias}-dica`}
        >
          <legend className="mb-1.5 font-display text-sm font-semibold text-text-secondary">Categoria da CNH *</legend>
          {original && !categoriaReconhecida && (
            <Alert tone="warning">
              Categoria legada {JSON.stringify(original.categoria_cnh)}. Confirme a habilitação antes de selecionar uma nova combinação.
            </Alert>
          )}
          {original && categoriaReconhecida && categoriaReconhecida !== original.categoria_cnh && !categoriaConfirmada && (
            <Alert tone="warning">
              A categoria legada pode ser padronizada para {categoriaReconhecida}.
              <Button type="button" variant="ghost" size="sm" onClick={() => setCategoriaConfirmada(true)}>
                Confirmar categoria {categoriaReconhecida}
              </Button>
            </Alert>
          )}
          <div
            className={cn(
              'flex flex-wrap gap-2.5 rounded-md border-[1.5px] bg-surface p-2',
              erros.categoria_cnh ? 'border-danger' : 'border-border',
            )}
          >
            {LETRAS_CATEGORIA_CNH.map((letra) => {
              const selecionada = letras.includes(letra);
              return (
                <label
                  key={letra}
                  className={cn(
                    'flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[0.8125rem] transition-all duration-200',
                    selecionada
                      ? 'border-primary bg-primary-soft font-semibold text-primary'
                      : 'border-transparent bg-transparent text-text-secondary hover:bg-surface-hover',
                  )}
                >
                  <input
                    type="checkbox"
                    checked={selecionada}
                    onChange={() => alternarLetra(letra)}
                    disabled={bloqueado}
                    className="cursor-pointer"
                  />
                  {letra}
                </label>
              );
            })}
          </div>
          <p id={`${idCategorias}-dica`} className="m-0 text-xs text-text-muted">
            Marque uma entre B, C, D e E (a maior já inclui as menores); a A pode ser somada a ela.
          </p>
          {erros.categoria_cnh && (
            <p id={`${idCategorias}-erro`} className="m-0 text-xs font-semibold text-danger-strong">
              {erros.categoria_cnh}
            </p>
          )}
        </fieldset>

        {/* Rodapé de ações */}
        <div className="mt-2 flex flex-wrap justify-end gap-2 border-t border-divider pt-3">
          <Button variant="primary" type="submit" disabled={bloqueado}>
            {salvando ? 'Salvando...' : modo === 'criar' ? 'Cadastrar Motorista' : 'Salvar alterações'}
          </Button>
        </div>
      </form>
    </Modal>,
    document.body,
  );
}
