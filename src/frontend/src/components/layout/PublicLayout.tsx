import { useContext, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { ArrowUpRight, Globe, Mail, MapPin, Phone } from 'lucide-react';
import { recursoAtivo } from '../../config/recursosBackend';
import { cn } from '../../utils/cn';
import { Modal } from '../ui';
import { AcoesPublicasContext, ID_CONTEUDO } from './AcoesPublicasContext';

const LINK_PORTAL_FSPH = 'https://fsph.se.gov.br/';
const LINK_SIC_FSPH = 'https://fsph.se.gov.br/transparencia/sic-esic';
const ENDERECO_FSPH = 'Av. Prof. José Bonifácio Fortes Neto, 400 – Capucho, Aracaju/SE';
const TELEFONE_FSPH_EXIBICAO = '(79) 3234-6070';
const TELEFONE_FSPH_HREF = 'tel:+557932346070';
const EMAIL_OUVIDORIA_FSPH = 'ouvidoria.fsph@fsph.se.gov.br';

const CLASSE_LINK_NAV =
  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-display text-[0.8125rem] font-medium whitespace-nowrap text-white/85 no-underline transition-colors hover:bg-white/10 hover:text-white sm:text-sm';

const CLASSE_LINK_NAV_ATIVO =
  'bg-primary-soft font-semibold text-navy-800 shadow-xs hover:bg-white hover:text-navy-800';

/** Moldura compartilhada das páginas públicas do portal: barra institucional, conteúdo, contatos e rodapé. */
export function PublicLayout() {
  const acoes = useContext(AcoesPublicasContext);
  const [contatosAbertos, setContatosAbertos] = useState(false);

  const portalSvoAtivo = recursoAtivo('portalSvo');
  const acompanhamentoAtivo = recursoAtivo('acompanhamentoExterno');

  return (
    <div className="flex min-h-screen flex-col bg-gradient-to-b from-slate-50 via-slate-100 to-slate-200 font-sans">
      {acoes?.saltoConteudo}

      <header className="w-full shrink-0 border-b border-white/10 bg-navy-800 shadow-md">
        <div className="flex h-14 w-full items-center justify-between gap-3 px-4 sm:px-6">
          <Link
            to={portalSvoAtivo ? '/solicitar-svo' : '/acompanhar'}
            className="inline-flex shrink-0 items-center no-underline"
          >
            <img
              src="/assets/logo.png"
              alt="FSPH - Fundação de Saúde Parreiras Horta"
              className="h-8 w-auto object-contain sm:h-9"
            />
          </Link>

          <nav
            aria-label="Navegação do portal público"
            className="flex items-center gap-1.5 sm:gap-2.5"
          >
            {portalSvoAtivo && (
              <NavLink
                to="/solicitar-svo"
                className={({ isActive }) =>
                  cn(CLASSE_LINK_NAV, 'hidden sm:inline-flex', isActive && CLASSE_LINK_NAV_ATIVO)
                }
              >
                Solicitar SVO
              </NavLink>
            )}
            {acompanhamentoAtivo && (
              <NavLink
                to="/acompanhar"
                className={({ isActive }) => cn(CLASSE_LINK_NAV, isActive && CLASSE_LINK_NAV_ATIVO)}
              >
                Acompanhar
              </NavLink>
            )}
            <button
              type="button"
              onClick={() => setContatosAbertos(true)}
              className={cn(CLASSE_LINK_NAV, 'cursor-pointer border-0 bg-transparent')}
            >
              Contatos
            </button>
            <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-white/20 sm:inline-block" />
            <a
              href={LINK_PORTAL_FSPH}
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-2 rounded-lg border border-white/35 bg-transparent px-3 py-1.5 font-display text-[0.8125rem] font-semibold whitespace-nowrap text-white no-underline transition-colors hover:border-white/60 hover:bg-white/10 sm:inline-flex"
            >
              <Globe size={15} aria-hidden="true" />
              <span>Portal FSPH</span>
            </a>
          </nav>
        </div>
      </header>

      <main
        id={ID_CONTEUDO}
        tabIndex={-1}
        className="mx-auto w-full max-w-xl flex-1 px-4 pt-6 pb-20 sm:pt-8 sm:pb-12"
      >
        <div className="mb-4 flex justify-center">
          <img
            src="/assets/FSPH_PIN.png"
            alt=""
            aria-hidden="true"
            className="block h-12 w-auto object-contain sm:h-14"
          />
        </div>
        <Outlet />
      </main>

      <footer className="border-t border-border/80 bg-surface/65 px-4 py-5 text-center text-xs text-text-muted">
        <div className="mx-auto flex max-w-xl flex-col items-center gap-2">
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
            <a
              href={LINK_PORTAL_FSPH}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-primary no-underline hover:underline"
            >
              Portal FSPH
            </a>
            {acompanhamentoAtivo && (
              <Link
                to="/acompanhar"
                className="font-medium text-primary no-underline hover:underline"
              >
                Acompanhar solicitação
              </Link>
            )}
            <a
              href={`mailto:${EMAIL_OUVIDORIA_FSPH}`}
              className="font-medium text-primary no-underline hover:underline"
            >
              Ouvidoria
            </a>
            <a
              href={LINK_SIC_FSPH}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-primary no-underline hover:underline"
            >
              SIC — Serviço de Informação ao Cidadão
            </a>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-text-secondary">
            <span>{ENDERECO_FSPH}</span>
            <span aria-hidden="true">•</span>
            <a
              href={TELEFONE_FSPH_HREF}
              className="font-semibold text-primary no-underline hover:underline"
            >
              {TELEFONE_FSPH_EXIBICAO}
            </a>
          </div>

          <p className="text-[0.6875rem] leading-snug text-text-subtle">
            Sistema Integrado de Gestão de Frotas • FSPH
          </p>
        </div>
      </footer>

      {acoes?.preferencias && (
        <div className="fixed right-4 bottom-4 z-40 sm:right-5 sm:bottom-5">
          {acoes.preferencias}
        </div>
      )}

      <Modal
        isOpen={contatosAbertos}
        title="Contatos institucionais — FSPH"
        onClose={() => setContatosAbertos(false)}
        maxWidth={460}
      >
        <div className="flex flex-col gap-2.5 text-sm">
          <div className="flex items-start gap-3 rounded-lg border border-border bg-surface-alt p-3">
            <Phone size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-text-muted">Telefone institucional</p>
              <a
                href={TELEFONE_FSPH_HREF}
                className="font-semibold text-primary no-underline hover:underline"
              >
                {TELEFONE_FSPH_EXIBICAO}
              </a>
            </div>
          </div>

          <div className="flex items-start gap-3 rounded-lg border border-border bg-surface-alt p-3">
            <Mail size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-text-muted">Ouvidoria FSPH</p>
              <a
                href={`mailto:${EMAIL_OUVIDORIA_FSPH}`}
                className="font-semibold break-all text-primary no-underline hover:underline"
              >
                {EMAIL_OUVIDORIA_FSPH}
              </a>
            </div>
          </div>

          <div className="flex items-start gap-3 rounded-lg border border-border bg-surface-alt p-3">
            <MapPin size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-text-muted">Endereço</p>
              <p className="text-text">{ENDERECO_FSPH}</p>
            </div>
          </div>

          <div className="mt-1 flex flex-wrap gap-2 border-t border-divider pt-2">
            <a
              href={LINK_PORTAL_FSPH}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-border-strong bg-surface px-3 py-2 text-xs font-semibold text-primary no-underline hover:bg-primary-soft"
            >
              Portal FSPH
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
            <a
              href={LINK_SIC_FSPH}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-border-strong bg-surface px-3 py-2 text-xs font-semibold text-primary no-underline hover:bg-primary-soft"
            >
              SIC e e-SIC (Acesso à informação)
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          </div>
        </div>
      </Modal>
    </div>
  );
}
