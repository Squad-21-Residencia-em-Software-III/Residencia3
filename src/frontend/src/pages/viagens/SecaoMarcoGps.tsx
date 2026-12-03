import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Loader2,
  MapPin,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { Alert, Badge, Button, Textarea } from '../../components/ui';
import { LIMITE_PRECISAO_GPS_METROS } from '../../utils/geolocalizacaoOperacional';
import type { EstadoMarcoGps } from './useMarcoGps';

interface SecaoMarcoGpsProps {
  gps: EstadoMarcoGps;
  disabled?: boolean;
  /** Quando há pedido de dispensa de foto no mesmo marco, sinaliza a independência/vínculo. */
  excecaoFotoVinculada?: boolean;
}

function formatarHorario(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  return data.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatarDataHora(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  return data.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * Bloco visual de localização GPS, dispensas independentes, registro administrativo e exceção emergencial
 * integrado aos modais operacionais de saída, chegada, entrega e encerramento.
 */
export function SecaoMarcoGps({
  gps,
  disabled = false,
  excecaoFotoVinculada = false,
}: SecaoMarcoGpsProps) {
  if (!gps.ativo) return null;

  if (gps.acessoRevogado) {
    return (
      <Alert tone="danger" className="mb-4" title="Acesso ou sessão encerrada">
        <p>{gps.erroPolitica ?? 'Sua autorização para este registro foi encerrada.'}</p>
      </Alert>
    );
  }

  if (gps.conflitoMarco?.reconciliando) {
    return (
      <div
        role="status"
        className="mb-4 rounded-xl border border-warning/40 bg-warning-bg/70 p-3.5 text-xs text-text-secondary"
      >
        <div className="flex items-center gap-2 font-semibold text-text">
          <Loader2 size={15} className="animate-spin text-warning" aria-hidden="true" />
          {gps.conflitoMarco.mensagem}
        </div>
      </div>
    );
  }

  if (gps.conflitoMarco?.encerrado) {
    return (
      <Alert tone="danger" className="mb-4" title="Ação não permitida no estado atual">
        <p>{gps.conflitoMarco.mensagem}</p>
        {gps.conflitoMarco.reenvioIndeterminado && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            disabled={disabled}
            onClick={() => void gps.reconciliarReenvio()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Atualizar estado da operação
          </Button>
        )}
      </Alert>
    );
  }

  if (gps.consultandoPolitica) {
    return (
      <div
        role="status"
        className="mb-4 rounded-xl border border-info/30 bg-primary-soft/60 p-3.5 text-xs text-text-secondary"
      >
        <div className="flex items-center gap-2 font-semibold text-text">
          <Loader2 size={15} className="animate-spin text-primary" aria-hidden="true" />
          Verificando requisitos de localização do marco…
        </div>
      </div>
    );
  }

  if (gps.erroPolitica) {
    return (
      <Alert tone="danger" className="mb-4" title="Erro ao consultar requisitos de GPS">
        <div className="flex flex-col gap-2">
          <p>{gps.erroPolitica}</p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => void gps.consultarPolitica()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Tentar novamente
            </Button>
          </div>
        </div>
      </Alert>
    );
  }

  if (!gps.exigido) {
    if (gps.conflitoMarco) {
      return (
        <Alert tone="warning" className="mb-4" title="Contexto atualizado no servidor">
          {gps.conflitoMarco.mensagem}
        </Alert>
      );
    }
    return null;
  }

  const avisoConflito = gps.conflitoMarco ? (
    <Alert tone="warning" className="mb-3" title="Contexto atualizado no servidor">
      {gps.conflitoMarco.mensagem}
    </Alert>
  ) : null;

  // 1) Perfil Gestor / Administrador: nunca captura GPS do escritório como se fosse o veículo
  if (gps.ehGestor) {
    return (
      <>
        {avisoConflito}
        <div className="mb-4 rounded-xl border border-info/35 bg-primary-soft/55 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 font-display text-[0.8125rem] font-bold text-text">
              <Building2 size={16} className="text-info" aria-hidden="true" />
              <span>Registro administrativo do marco</span>
            </div>
            <Badge tone="info">Sem GPS do escritório</Badge>
          </div>
          <p className="mb-2.5 text-xs leading-relaxed text-text-secondary">
            A localização do navegador do gestor <strong>não é capturada</strong> como posição do
            veículo. Informe a justificativa operacional para registrar esta ação
            administrativamente.
          </p>
          <Textarea
            label="Justificativa do registro administrativo *"
            value={gps.motivoAdministrativo}
            maxLength={500}
            disabled={disabled}
            placeholder="Ex.: saída conferida presencialmente pela gestão de frota"
            onChange={(e) => gps.alterarMotivoAdministrativo(e.target.value)}
          />
          <p className="mt-1 text-[0.6875rem] leading-snug text-text-muted">
            A justificativa fica gravada de forma auditável junto ao marco operacional.
          </p>
        </div>
      </>
    );
  }

  // 2) Perfil Motorista — capturando (tentativa 1: 5s, tentativa 2: 15s)
  if (gps.capturando) {
    return (
      <>
        {avisoConflito}
        <div
          role="status"
          aria-live="polite"
          className="mb-4 rounded-xl border border-info/35 bg-primary-soft/55 p-3.5"
        >
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 font-display text-[0.8125rem] font-bold text-text">
              <Loader2 size={15} className="animate-spin text-primary" aria-hidden="true" />
              <span>Localização GPS do marco</span>
            </div>
            <Badge tone="info">
              {gps.tentativaCaptura === 1 ? 'Tentativa 1 de 2 (5 s)' : 'Tentativa 2 de 2 (15 s)'}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-text-secondary">
            Obtendo coordenadas do aparelho para registrar este marco. Se o sinal demorar, faremos
            automaticamente uma nova tentativa de até 15 s.
          </p>
          <p className="mt-2.5 border-t border-border/70 pt-2 text-[0.6875rem] leading-snug text-text-muted">
            A localização é registrada apenas neste marco operacional para auditoria da frota (sem
            rastreamento ao vivo em painel). Retenção conforme política da FSPH.
          </p>
        </div>
      </>
    );
  }

  // 3) Perfil Motorista — posição capturada (precisão boa ou baixa > 150 m)
  if (gps.posicao) {
    const baixa = gps.baixaPrecisao;
    return (
      <>
        {avisoConflito}
        <div
          className={
            baixa
              ? 'mb-4 rounded-xl border border-amber-300 bg-amber-50/80 p-3.5'
              : 'mb-4 rounded-xl border border-emerald-300 bg-emerald-50/75 p-3.5'
          }
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 font-display text-[0.8125rem] font-bold text-text">
              <MapPin
                size={16}
                className={baixa ? 'text-warning' : 'text-success'}
                aria-hidden="true"
              />
              <span>Localização GPS capturada</span>
            </div>
            <Badge tone={baixa ? 'warning' : 'success'}>
              {baixa
                ? `Baixa precisão • ${Math.round(gps.posicao.precisaoMetros)} m`
                : `Precisão ${Math.round(gps.posicao.precisaoMetros)} m`}
            </Badge>
          </div>

          <div className="grid grid-cols-3 gap-2 rounded-lg border border-border/80 bg-surface/90 p-2.5">
            <div>
              <p className="text-[0.625rem] font-semibold text-text-muted uppercase">Latitude</p>
              <p
                data-testid="gps-latitude"
                className="mt-0.5 font-mono text-xs font-bold text-text"
              >
                {gps.posicao.latitude.toFixed(6)}
              </p>
            </div>
            <div>
              <p className="text-[0.625rem] font-semibold text-text-muted uppercase">Longitude</p>
              <p
                data-testid="gps-longitude"
                className="mt-0.5 font-mono text-xs font-bold text-text"
              >
                {gps.posicao.longitude.toFixed(6)}
              </p>
            </div>
            <div>
              <p className="text-[0.625rem] font-semibold text-text-muted uppercase">
                Capturado às
              </p>
              <p className="mt-0.5 font-mono text-xs font-bold text-text">
                {formatarHorario(gps.posicao.capturadoEm)}
              </p>
            </div>
          </div>

          {baixa && (
            <Alert tone="warning" className="mt-2.5">
              <strong>Precisão acima de {LIMITE_PRECISAO_GPS_METROS} m:</strong> o registro continua
              permitido e será aceito com indicação de baixa precisão. Se puder, vá a um local mais
              aberto e toque em &ldquo;Capturar novamente&rdquo;.
            </Alert>
          )}

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[0.6875rem] text-text-muted">Coordenadas somente leitura</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => void gps.capturarLocalizacao()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Capturar novamente
            </Button>
          </div>

          <p className="mt-2 border-t border-border/70 pt-2 text-[0.6875rem] leading-snug text-text-muted">
            Registro pontual deste marco (sem rastreamento ao vivo). Você pode repetir a captura
            antes de confirmar.
          </p>
        </div>
      </>
    );
  }

  // 4) Perfil Motorista — dispensa de GPS aprovada e vigente
  if (gps.dispensaAprovada) {
    return (
      <>
        {avisoConflito}
        <div className="mb-4 rounded-xl border border-emerald-300 bg-emerald-50/75 p-3.5">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 font-display text-[0.8125rem] font-bold text-text">
              <CheckCircle2 size={16} className="text-success" aria-hidden="true" />
              <span>Dispensa de GPS autorizada</span>
            </div>
            <Badge tone="success">
              {gps.dispensaAprovada.excecaoFotoId
                ? 'Aprovada • GPS + Foto'
                : 'Aprovada • Somente GPS'}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-text-secondary">
            {gps.dispensaAprovada.expiraEm ? (
              <>
                Autorização válida até{' '}
                <strong>{formatarDataHora(gps.dispensaAprovada.expiraEm)}</strong>.{' '}
              </>
            ) : null}
            Você já pode confirmar esta ação sem coordenadas GPS (a foto do odômetro continua
            independente).
          </p>
          <div className="mt-2.5 flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => void gps.capturarLocalizacao()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Tentar usar GPS mesmo assim
            </Button>
          </div>
        </div>
      </>
    );
  }

  // 5) Perfil Motorista — modo emergência (somente se flag emergenciaGps ligada)
  if (gps.emergenciaPermitida && gps.modoEmergencia) {
    return (
      <>
        {avisoConflito}
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50/85 p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 font-display text-[0.8125rem] font-bold text-text">
              <ShieldAlert size={16} className="text-warning" aria-hidden="true" />
              <span>Exceção emergencial sem GPS</span>
            </div>
            <Badge tone="warning">Sujeita a revisão posterior</Badge>
          </div>
          <p className="mb-2.5 text-xs leading-relaxed text-text-secondary">
            Use apenas quando não for possível obter GPS nem aguardar dispensa prévia. O registro
            ficará visível na fila de revisão da gestão.
          </p>
          <Textarea
            label="Motivo obrigatório da emergência *"
            value={gps.motivoEmergencia}
            maxLength={500}
            disabled={disabled}
            placeholder="Descreva a situação que impediu a leitura do GPS"
            onChange={(e) => gps.alterarMotivoEmergencia(e.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => gps.ativarModoEmergencia(false)}
            >
              Voltar para captura GPS
            </Button>
            <span className="text-[0.6875rem] font-semibold text-warning">
              Auditoria obrigatória
            </span>
          </div>
        </div>
      </>
    );
  }

  // 6) Perfil Motorista — GPS falhou / indisponível / permissão negada -> repetir ou solicitar dispensa
  return (
    <>
      {avisoConflito}
      <div className="mb-4 rounded-xl border border-danger/35 bg-danger-soft/75 p-3.5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 font-display text-[0.8125rem] font-bold text-text">
            <AlertTriangle size={16} className="text-danger" aria-hidden="true" />
            <span>Localização GPS indisponível</span>
          </div>
          {gps.falhaGps && (
            <Badge tone="danger">
              {gps.falhaGps.codigo === 'SEM_PERMISSAO'
                ? 'Permissão negada'
                : gps.falhaGps.codigo === 'TEMPO_ESGOTADO'
                  ? 'Tempo esgotado'
                  : gps.falhaGps.codigo === 'CONTEXTO_INSEGURO'
                    ? 'Requer HTTPS'
                    : 'Sinal indisponível'}
            </Badge>
          )}
        </div>

        {gps.falhaGps && (
          <p className="mb-2.5 text-xs leading-relaxed text-danger-strong">
            {gps.falhaGps.mensagem}
          </p>
        )}

        <div className="mb-3 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => void gps.capturarLocalizacao()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Tentar capturar GPS novamente
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || gps.consultandoDispensas}
            onClick={gps.atualizarDispensas}
          >
            {gps.consultandoDispensas ? 'Consultando…' : 'Atualizar status da dispensa'}
          </Button>
          {gps.emergenciaPermitida && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => gps.ativarModoEmergencia(true)}
            >
              <ShieldAlert size={14} aria-hidden="true" />
              Registrar emergência
            </Button>
          )}
        </div>

        {gps.erroDispensa && (
          <Alert tone="danger" className="mb-2.5">
            {gps.erroDispensa}
          </Alert>
        )}

        {gps.dispensaExpirada && (
          <Alert tone="warning" className="mb-2.5" title="Dispensa de GPS expirada">
            A autorização #{gps.dispensaExpirada.id} venceu
            {gps.dispensaExpirada.expiraEm
              ? ` em ${formatarDataHora(gps.dispensaExpirada.expiraEm)}`
              : ''}
            . Capture a localização GPS ou solicite uma nova dispensa.
          </Alert>
        )}

        {gps.pedidoPendente ? (
          <Alert tone="warning" title="Pedido de dispensa de GPS em análise">
            <p className="text-xs">
              Seu pedido (#{gps.pedidoPendente.id}) aguarda decisão do gestor. Toque em
              &ldquo;Atualizar status da dispensa&rdquo; após a aprovação ou tente capturar o GPS
              novamente.
            </p>
          </Alert>
        ) : (
          <div className="border-t border-border pt-3">
            {gps.ultimoPedidoRecusado && (
              <Alert tone="warning" className="mb-2.5">
                Pedido anterior (#{gps.ultimoPedidoRecusado.id}) recusado
                {gps.ultimoPedidoRecusado.justificativa
                  ? `: ${gps.ultimoPedidoRecusado.justificativa}`
                  : '.'}
              </Alert>
            )}
            <p className="mb-1 text-xs font-bold text-text">
              Solicitar dispensa de GPS para este marco
            </p>
            <p className="mb-2 text-[0.6875rem] leading-snug text-text-muted">
              A dispensa de GPS é independente da foto do odômetro (uma não libera a outra).
              {excecaoFotoVinculada
                ? ' Este pedido será vinculado ao seu pedido sem foto para análise conjunta.'
                : ''}
            </p>
            <Textarea
              label="Motivo da dispensa de GPS"
              value={gps.motivoDispensa}
              maxLength={500}
              disabled={disabled || gps.enviandoDispensa || gps.revalidacaoDispensaPendente}
              placeholder="Descreva o motivo (ex.: sem sinal GPS na garagem coberta)"
              onChange={(e) => gps.setMotivoDispensa(e.target.value)}
            />
            <div className="mt-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={
                  disabled ||
                  gps.enviandoDispensa ||
                  gps.revalidacaoDispensaPendente ||
                  gps.motivoDispensa.trim().length < 3
                }
                onClick={() => void gps.solicitarDispensa()}
              >
                {gps.enviandoDispensa ? 'Enviando pedido…' : 'Enviar pedido de dispensa de GPS'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
