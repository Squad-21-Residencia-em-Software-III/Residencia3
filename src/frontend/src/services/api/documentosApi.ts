import { request } from './http';

export type StatusVencimento = 'VENCIDO' | 'PROXIMO_VENCIMENTO' | 'VALIDO' | 'REVISAO_CADASTRAL';

export interface DocumentoComAlerta {
  id: string;
  documento_id: number;
  origem: 'MOTORISTA' | 'VEICULO';
  referencia_id: number;
  tipo_documento: string;
  data_vencimento: string | null;
  dias_para_vencimento: number | null;
  status_vencimento: StatusVencimento;
  identificacao: string;
}

export const documentosApi = {
  listarVencimentos: () =>
    request<DocumentoComAlerta[]>('GET', '/documentos/vencimentos'),
};

