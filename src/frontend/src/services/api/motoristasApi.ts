import type {
  AtualizarMotoristaInput,
  CriarMotoristaInput,
  Motorista,
  MotoristaDetalhe,
  MotoristaGravado,
  MotoristaIdentificacao,
  UsuarioElegivel,
} from '../../types/motorista';
import { request } from './http';

export const motoristasApi = {
  listar: (signal?: AbortSignal) => request<Motorista[]>('GET', '/motoristas', { signal, cache: 'no-store' }),
  consultarCnhNoPeriodo: (tipo: Motorista['tipo_motorista'], fim: string, signal?: AbortSignal) =>
    request<Motorista[]>('GET', '/motoristas', {
      query: { tipo_motorista: tipo, fim_previsto: fim }, signal, cache: 'no-store',
    }),
  buscarMeuPerfil: () => request<MotoristaIdentificacao>('GET', '/motoristas/me', { cache: 'no-store' }),
  listarUsuariosElegiveis: (signal?: AbortSignal) =>
    request<UsuarioElegivel[]>('GET', '/motoristas/usuarios-elegiveis', { signal, cache: 'no-store' }),
  buscar: (id: number, signal?: AbortSignal) =>
    request<MotoristaDetalhe>('GET', '/motoristas/' + id, { signal, cache: 'no-store' }),
  criar: (dados: CriarMotoristaInput) =>
    request<MotoristaGravado>('POST', '/motoristas', { body: dados, cache: 'no-store' }),
  atualizar: (id: number, dados: AtualizarMotoristaInput, versao: string) =>
    request<MotoristaGravado>('PATCH', '/motoristas/' + id, {
      body: dados,
      headers: { 'X-Versao-CNH': versao },
      cache: 'no-store',
    }),
};
