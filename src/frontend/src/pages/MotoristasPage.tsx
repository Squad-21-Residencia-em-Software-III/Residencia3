import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Avatar,
  Badge,
  Button,
  Card,
  FilterSelect,
  IdBadge,
  MetricCard,
  Pagination,
  SearchInput,
  Table,
  TableFilterCollapse,
  TableToolbar,
} from '../components/ui';
import type { BadgeTone, MetricTone } from '../components/ui';
import type { Motorista, StatusMotorista, TipoMotorista } from '../types/motorista';
import { RECURSOS_BACKEND } from '../config/recursosBackend';
import { mensagemDeErro } from '../services/api/http';
import { motoristasApi } from '../services/api/motoristasApi';
import { IndicadorCnh } from '../components/IndicadorCnh';
import { mascararCnh } from '../utils/cnh';
import { AVISO_FONTE_CNH } from '../utils/situacaoCnh';
import { usePermissao } from '../utils/permissoes';
import { ModalMotorista } from './motoristas/ModalMotorista';

type FiltroTipo = 'TODOS' | TipoMotorista;
type FiltroStatus = 'TODOS' | StatusMotorista;

// Status é definido pelo backend (sincronização com viagens); a tela apenas exibe.
const STATUS_MAP: Record<
  StatusMotorista,
  { label: string; tone: BadgeTone; metricTone: MetricTone; activeClass: string }
> = {
  DISPONIVEL: {
    label: 'Disponível',
    tone: 'success',
    metricTone: 'success',
    activeClass: 'border-emerald-600 bg-emerald-600 text-white',
  },
  DESIGNADO: {
    label: 'Designado',
    tone: 'warning',
    metricTone: 'warning',
    activeClass: 'border-amber-600 bg-amber-600 text-white',
  },
  EM_VIAGEM: {
    label: 'Em Viagem',
    tone: 'info',
    metricTone: 'primary',
    activeClass: 'border-primary bg-primary text-white',
  },
  AFASTADO: {
    label: 'Afastado',
    tone: 'danger',
    metricTone: 'danger',
    activeClass: 'border-rose-600 bg-rose-600 text-white',
  },
  INATIVO: {
    label: 'Inativo',
    tone: 'neutral',
    metricTone: 'neutral',
    activeClass: 'border-slate-500 bg-slate-500 text-white',
  },
};

function formatarData(iso: string) {
  const [ano, mes, dia] = iso.split('-');
  return `${dia}/${mes}/${ano}`;
}

export default function MotoristasPage() {
  const [motoristas, setMotoristas] = useState<Motorista[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [filtroTipo, setFiltroTipo] = useState<FiltroTipo>('TODOS');
  const [filtroStatus, setFiltroStatus] = useState<FiltroStatus>('TODOS');
  const [busca, setBusca] = useState('');
  const [filtrosAbertosMobile, setFiltrosAbertosMobile] = useState(false);
  const [modal, setModal] = useState<{ modo: 'criar' } | { modo: 'editar'; motoristaId: number } | null>(null);
  const { pode, podeGerenciarMotorista } = usePermissao();
  // SCRUM-308: a escrita depende da flag e da competência; o servidor repete as duas checagens.
  const escritaAtiva = RECURSOS_BACKEND.escritaMotoristas && pode('motoristas.gerenciar');

  const carregar = useCallback(() => {
    motoristasApi
      .listar()
      .then((lista) => {
        setMotoristas(lista);
        setErroCarga(null);
      })
      .catch((error) => setErroCarga(mensagemDeErro(error)))
      .finally(() => setCarregando(false));
  }, []);

  useEffect(carregar, [carregar]);

  const totais = useMemo(
    () => ({
      total: motoristas.length,
      disponiveis: motoristas.filter((m) => m.status === 'DISPONIVEL').length,
      designados: motoristas.filter((m) => m.status === 'DESIGNADO').length,
      emViagem: motoristas.filter((m) => m.status === 'EM_VIAGEM').length,
      // SCRUM-309: a situação vem do backend (dia civil em Brasília), não do relógio do navegador
      vencidas: motoristas.filter((m) => m.situacao_cnh?.situacao === 'VENCIDA').length,
      aVencer: motoristas.filter((m) => m.situacao_cnh?.situacao === 'A_VENCER').length,
      incompletas: motoristas.filter((m) => m.situacao_cnh?.situacao === 'INCOMPLETA').length,
    }),
    [motoristas],
  );

  const filtrados = useMemo(
    () =>
      motoristas.filter((m) => {
        const bateTipo = filtroTipo === 'TODOS' || m.tipo_motorista === filtroTipo;
        const bateStatus = filtroStatus === 'TODOS' || m.status === filtroStatus;
        if (!bateTipo || !bateStatus) return false;
        // A busca é só por nome: a lista não recebe o número da CNH (SCRUM-308).
        if (busca.trim() && !m.nome.toLowerCase().includes(busca.trim().toLowerCase())) return false;
        return true;
      }),
    [motoristas, filtroTipo, filtroStatus, busca],
  );

  const alternarStatus = (status: StatusMotorista) =>
    setFiltroStatus(filtroStatus === status ? 'TODOS' : status);

  return (
    <div className="grid gap-6">
      {/* ── Cards de Resumo (Clicáveis como Filtros Rápidos) ── */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 lg:gap-4">
        <MetricCard
          label="Total de Motoristas"
          value={totais.total}
          tone="neutral"
          className="px-5 py-4"
        />
        <MetricCard
          label="Disponíveis"
          value={totais.disponiveis}
          tone="success"
          isActive={filtroStatus === 'DISPONIVEL'}
          onClick={() => alternarStatus('DISPONIVEL')}
          className="px-5 py-4"
        />
        <MetricCard
          label="Designados"
          value={totais.designados}
          tone="warning"
          isActive={filtroStatus === 'DESIGNADO'}
          onClick={() => alternarStatus('DESIGNADO')}
          className="px-5 py-4"
        />
        <MetricCard
          label="Em Viagem"
          value={totais.emViagem}
          tone="primary"
          isActive={filtroStatus === 'EM_VIAGEM'}
          onClick={() => alternarStatus('EM_VIAGEM')}
          className="px-5 py-4"
        />
        <MetricCard
          label="CNH Vencida"
          value={totais.vencidas}
          tone="danger"
          subtitle={`${totais.aVencer} a vencer em até 30 dias · ${totais.incompletas} com cadastro incompleto`}
          className="col-span-2 px-5 py-4 lg:col-span-1"
        />
      </div>

      <Card>
        <TableToolbar
          title="Motoristas"
          subtitle={`${filtrados.length} de ${motoristas.length} motoristas listados`}
          onFilter={() => setFiltrosAbertosMobile((f) => !f)}
          actions={
            escritaAtiva ? (
              <Button size="sm" onClick={() => setModal({ modo: 'criar' })}>
                Cadastrar motorista
              </Button>
            ) : undefined
          }
          isFilterActive={
            filtroTipo !== 'TODOS' ||
            filtroStatus !== 'TODOS' ||
            Boolean(busca) ||
            filtrosAbertosMobile
          }
        />

        {/* Barra de Filtros: Busca + Tipo + Status */}
        <TableFilterCollapse isOpen={filtrosAbertosMobile}>
          {/* Busca textual na esquerda */}
          <SearchInput
            value={busca}
            onChange={setBusca}
            placeholder="Buscar por nome..."
          />

          {/* Filtros em dropdown na sequência */}
          <FilterSelect
            aria-label="Filtrar por tipo de motorista"
            value={filtroTipo}
            onChange={(val) => setFiltroTipo(val as FiltroTipo)}
            options={[
              { value: 'TODOS', label: 'Todos os tipos' },
              { value: 'FROTA', label: 'Motoristas Frota' },
              { value: 'SVO', label: 'Motoristas SVO' },
            ]}
          />

          <FilterSelect
            aria-label="Filtrar por status do motorista"
            value={filtroStatus}
            onChange={(val) => setFiltroStatus(val as FiltroStatus)}
            options={[
              { value: 'TODOS', label: 'Todos os status' },
              { value: 'DISPONIVEL', label: 'Disponível' },
              { value: 'DESIGNADO', label: 'Designado' },
              { value: 'EM_VIAGEM', label: 'Em Viagem' },
              { value: 'AFASTADO', label: 'Afastado' },
              { value: 'INATIVO', label: 'Inativo' },
            ]}
          />

          {(filtroTipo !== 'TODOS' || filtroStatus !== 'TODOS' || busca) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setBusca('');
                setFiltroTipo('TODOS');
                setFiltroStatus('TODOS');
              }}
            >
              Limpar
            </Button>
          )}
        </TableFilterCollapse>

        <p className="m-0 px-4 pb-2 text-xs text-text-muted sm:px-5">{AVISO_FONTE_CNH}</p>
        <Table>
          <thead>
            <tr>
              <th>Motorista</th>
              <th>Número da CNH</th>
              <th>Categoria</th>
              <th>Validade da CNH</th>
              <th>Tipo</th>
              <th>Status</th>
              {escritaAtiva && <th>Ações</th>}
            </tr>
          </thead>
          <tbody>
            {filtrados.length === 0 ? (
              <tr>
                <td colSpan={escritaAtiva ? 7 : 6} className="p-8 text-center text-slate-500">
                  {carregando ? 'Carregando motoristas...' : erroCarga ?? 'Nenhum motorista encontrado para este filtro.'}
                </td>
              </tr>
            ) : (
              filtrados.map((m) => {
                const statusInfo = STATUS_MAP[m.status] ?? { label: m.status, tone: 'neutral' as BadgeTone };
                return (
                  <tr key={m.id}>
                    <td>
                      <span className="flex items-center gap-2.5">
                        <Avatar name={m.nome} />
                        <strong className="font-semibold text-slate-900">{m.nome}</strong>
                      </span>
                    </td>
                    <td>
                      <IdBadge id={mascararCnh(m.cnh_final)} />
                    </td>
                    <td>{m.categoria_cnh}</td>
                    <td>
                      <span className="flex items-center gap-2">
                        {formatarData(m.validade_cnh)}
                        <IndicadorCnh indicacao={m.situacao_cnh} />
                      </span>
                    </td>
                    <td>
                      <Badge tone={m.tipo_motorista === 'SVO' ? 'purple' : 'neutral'}>{m.tipo_motorista}</Badge>
                    </td>
                    <td>
                      <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
                    </td>
                    {escritaAtiva && (
                      <td>
                        {podeGerenciarMotorista(m.tipo_motorista) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Editar CNH de ${m.nome}`}
                            onClick={() => setModal({ modo: 'editar', motoristaId: m.id })}
                          >
                            Editar
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>

        <Pagination showing={`1–${filtrados.length}`} total={filtrados.length} />
      </Card>

      {modal && (
        <ModalMotorista
          {...modal}
          onClose={() => setModal(null)}
          onSalvo={carregar}
        />
      )}
    </div>
  );
}
