// Snapshot da SCRUM-416. Alterações de catálogo entram por uma migration nova.
const classes = [
  ['ADMINISTRADOR', 'Administrador'],
  ['GESTOR_FROTA', 'Gestor de Frota'],
  ['GESTOR_SVO', 'Gestor SVO'],
  ['SOLICITANTE', 'Solicitante'],
  ['MOTORISTA_FROTA', 'Motorista Frota'],
  ['MOTORISTA_SVO', 'Motorista SVO'],
  ['INTEGRANTE_SVO', 'Integrante SVO'],
];
const [administrador, gestorFrota, gestorSvo, solicitante, motoristaFrota, motoristaSvo, integranteSvo] =
  classes.map(([codigo]) => codigo);

const escopo = (operacao, alcance) => ({ operacao, alcance });
const adm = escopo('ADM', 'OPERACAO');
const svo = escopo('SVO', 'OPERACAO');
const admUnidades = escopo('ADM', 'UNIDADES');
const svoUnidades = escopo('SVO', 'UNIDADES');
const admProprio = escopo('ADM', 'PROPRIO');
const admVinculado = escopo('ADM', 'VINCULADO');
const svoVinculado = escopo('SVO', 'VINCULADO');
const global = escopo('GLOBAL', 'GLOBAL');
const proprio = escopo('GLOBAL', 'PROPRIO');

const gestaoAdm = { [administrador]: [adm], [gestorFrota]: [adm] };
const adminAmbas = { ...gestaoAdm, [administrador]: [adm, svo] };
const gestaoSvo = { [administrador]: [svo], [gestorSvo]: [svoUnidades] };
const gestaoFrotas = { ...gestaoAdm, ...gestaoSvo, [administrador]: [adm, svo] };
const execucaoFrotas = {
  ...gestaoFrotas, [motoristaFrota]: [admVinculado], [motoristaSvo]: [svoVinculado],
};
const todosProprio = Object.fromEntries(classes.map(([codigo]) => [codigo, [proprio]]));
const solicitaAdm = {
  [administrador]: [admProprio], [gestorFrota]: [admProprio],
  [gestorSvo]: [admProprio], [solicitante]: [admProprio],
};
const adminGlobal = { [administrador]: [global] };

// Cada linha é uma ação distinta. Grupos compartilham apenas os mesmos escopos e equivalência.
const grupos = [
  ['dashboard', '/dashboard', gestaoAdm, { indicadores: 'Consultar indicadores operacionais' }],
  ['solicitacoes_adm', '/solicitacoes-viagem', gestaoAdm, {
    consultar: 'Consultar solicitações administrativas', disponibilidade: 'Consultar disponibilidade para a solicitação',
    aprovar: 'Aprovar solicitação', recusar: 'Recusar solicitação',
  }],
  ['solicitacoes_adm', '/solicitacoes-viagem', solicitaAdm, { criar: 'Criar solicitação administrativa' }],
  ['solicitacoes_adm', 'GET /solicitacoes-viagem/minhas', Object.fromEntries(
    classes.map(([codigo]) => [codigo, [admProprio]]),
  ), { consultar_proprias: 'Consultar solicitações administrativas próprias' }],
  ['solicitacoes_adm', '/solicitacoes-viagem/:id/roteiro', {}, {
    consultar_roteiro: 'Consultar roteiro da solicitação', consultar_versoes: 'Consultar versões do roteiro',
    editar_roteiro: 'Editar roteiro da solicitação',
  }, { escopos: [adm, admUnidades, admProprio] }],
  ['solicitacoes_svo', '/solicitacoes-svo', gestaoSvo, {
    consultar: 'Consultar solicitações SVO', criar: 'Registrar solicitação interna SVO',
    iniciar_analise: 'Iniciar análise', confirmar: 'Confirmar solicitação SVO', recusar: 'Recusar solicitação SVO',
    verificar_autenticidade: 'Registrar verificação de autenticidade', corrigir_local: 'Corrigir local na triagem',
    decidir_cancelamento: 'Decidir pedido de cancelamento externo', revogar_credencial: 'Revogar credencial externa',
  }],
  ['solicitacoes_svo', '/solicitacoes-svo/:id/detalhes-externos', gestaoSvo, {
    consultar_mascarado: 'Consultar dados externos mascarados',
    revelar_documento: 'Revelar documento com finalidade auditada',
    revelar_saude: 'Revelar informações de saúde com finalidade auditada',
  }, { sensivel: true }],
  ['viagens', '/viagens', execucaoFrotas, {
    consultar: 'Consultar viagens', iniciar: 'Iniciar viagem', finalizar: 'Finalizar viagem',
  }],
  ['viagens', '/viagens', gestaoFrotas, { agendar: 'Agendar ou alocar viagem', cancelar: 'Cancelar viagem' }],
  ['viagens', '/viagens/minhas', { [gestorSvo]: [admProprio] }, { consultar_proprias: 'Consultar viagens solicitadas pelo usuário' }],
  ['viagens', '/viagens/administrativas/:id/reprogramar', {
    [administrador]: [adm], [gestorFrota]: [admUnidades],
  }, { reprogramar_adm: 'Reprogramar viagem administrativa' }],
  ['coletas_svo', '/viagens/ordens-svo', gestaoSvo, {
    consultar_pendentes: 'Consultar ordens pendentes', consultar_alertas: 'Consultar alertas da coleta',
    consultar_designacoes: 'Consultar designações da ordem', reprogramar: 'Reprogramar ordem SVO',
  }],
  ['coletas_svo', '/viagens/coletas-svo/minhas', { [integranteSvo]: [svoVinculado] }, {
    consultar_designadas: 'Consultar coletas com designação individual',
  }],
  ['coletas_svo', '/viagens/ordens-svo/:id/chegar-local', { [motoristaSvo]: [svoVinculado] }, {
    registrar_chegada: 'Registrar chegada do motorista designado',
  }],
  ['coletas_svo', '/viagens/deslocamentos-svo e /viagens/ordens-svo', {}, {
    consultar_sede: 'Consultar sede operacional SVO', consultar_roteiro: 'Consultar roteiro SVO',
    publicar_roteiro: 'Publicar roteiro SVO', consultar_versoes: 'Consultar versões de roteiro SVO',
    consultar_correcoes: 'Consultar correções de roteiro', solicitar_correcao: 'Solicitar correção de roteiro',
    decidir_correcao: 'Decidir correção de roteiro', finalizar_deslocamento: 'Finalizar deslocamento SVO',
  }, { escopos: [svo, svoUnidades, svoVinculado] }],
  ['historico_gps', '/viagens/{administrativas,svo}/:id/historico-geografico', execucaoFrotas, {
    consultar: 'Consultar histórico geográfico',
  }, { sensivel: true }],
  ['historico_gps', '/viagens/{administrativas,svo}/:id/historico-geografico/exportacao', gestaoFrotas, {
    exportar: 'Exportar histórico geográfico',
  }, { sensivel: true }],
  ['veiculos', '/veiculos', execucaoFrotas, { consultar: 'Consultar veículos operacionais' }],
  ['veiculos', 'GET /veiculos (projeção reduzida)', { [gestorSvo]: [adm] }, {
    consultar_disponibilidade_adm: 'Consultar disponibilidade administrativa com campos reduzidos',
  }],
  ['veiculos', '/veiculos/svo', gestaoSvo, { disponiveis: 'Consultar veículos disponíveis SVO', ocupacao: 'Consultar ocupação SVO' }],
  ['veiculos', '/veiculos', gestaoFrotas, { criar: 'Cadastrar veículo', editar: 'Editar veículo' }],
  ['motoristas', '/motoristas', gestaoFrotas, { consultar: 'Consultar motoristas com CNH mascarada' }],
  ['motoristas', '/motoristas/me', todosProprio, { consultar_proprio: 'Consultar cadastro próprio de motorista' }],
  ['motoristas', '/motoristas', gestaoFrotas, {
    consultar_elegiveis: 'Consultar usuários elegíveis', consultar_cnh: 'Consultar detalhe com CNH',
    criar: 'Cadastrar motorista e CNH', editar: 'Editar motorista e CNH',
    consultar_conferencias: 'Consultar conferências de CNH', registrar_conferencia: 'Registrar conferência de CNH',
  }, { sensivel: true }],
  ['equipes_svo', '/equipes-svo', gestaoSvo, {
    consultar: 'Consultar equipes', consultar_disponibilidade: 'Consultar disponibilidade de equipe',
    criar: 'Criar equipe', editar: 'Editar equipe',
    consultar_integrantes: 'Consultar integrantes', consultar_integrantes_disponiveis: 'Consultar integrantes disponíveis',
    criar_integrante: 'Cadastrar integrante', editar_integrante: 'Editar integrante',
    vincular_integrante: 'Vincular integrante à equipe', desvincular_integrante: 'Desvincular integrante da equipe',
  }],
  ['abastecimentos', '/abastecimentos', {
    ...gestaoAdm, [administrador]: [adm, svo], [motoristaFrota]: [admVinculado], [motoristaSvo]: [svoVinculado],
  }, { consultar: 'Consultar abastecimentos por veículo', criar: 'Registrar abastecimento' }],
  ['manutencoes', '/manutencoes', adminAmbas, {
    consultar: 'Consultar manutenções', criar: 'Cadastrar manutenção', editar: 'Editar manutenção',
    mudar_status: 'Alterar estado da manutenção', excluir: 'Excluir manutenção',
  }],
  ['multas', '/multas', adminAmbas, {
    consultar: 'Consultar multas', consultar_resumo: 'Consultar resumo de multas',
    consultar_candidatos: 'Consultar candidatos a condutor', consultar_vinculo: 'Consultar histórico do vínculo',
    vincular_motorista: 'Resolver vínculo com motorista', consultar_fontes: 'Consultar fontes de conferência',
    consultar_conferencias: 'Consultar conferências de multa', registrar_conferencia: 'Registrar conferência de multa',
    criar: 'Cadastrar multa', editar: 'Editar multa', excluir: 'Excluir multa',
  }],
  ['documentos', '/documentos/vencimentos', adminAmbas, {
    consultar_vencimentos: 'Consultar vencimentos de documentos',
  }],
  ['relatorios', '/relatorios', adminAmbas, {
    consultar: 'Consultar catálogo de relatórios',
    exportar_viagens: 'Exportar relatório de viagens', exportar_abastecimentos: 'Exportar relatório de abastecimentos',
    exportar_manutencoes: 'Exportar relatório de manutenções', exportar_multas: 'Exportar relatório de multas',
  }],
  ['mapas', '/mapas', { ...solicitaAdm, ...gestaoSvo, [administrador]: [admProprio, svo], [gestorSvo]: [admProprio, svoUnidades] }, {
    buscar: 'Buscar endereço', reverso: 'Resolver endereço por coordenadas', calcular_rota: 'Calcular rota',
  }],
  ['gps', '/percurso-gps', { [motoristaFrota]: [admVinculado], [motoristaSvo]: [svoVinculado] }, {
    consultar_captura: 'Consultar autorização da captura', sincronizar_posicoes: 'Sincronizar posições da viagem',
  }, { sensivel: true }],
  ['gps', '/viagens/gps', {}, {
    consultar_politica: 'Consultar política de GPS', consultar_dispensa: 'Consultar dispensa de GPS',
    solicitar_dispensa: 'Solicitar dispensa de GPS', decidir_dispensa: 'Decidir dispensa de GPS',
    revogar_dispensa: 'Revogar dispensa de GPS', consultar_emergencias: 'Consultar emergências pendentes',
    decidir_emergencia: 'Decidir emergência',
  }, { escopos: [adm, svo, svoUnidades, admVinculado, svoVinculado], sensivel: true }],
  ['paradas_adm', '/viagens/administrativas/:id/paradas', {}, {
    consultar_proximidade: 'Consultar proximidade da parada', solicitar_confirmacao: 'Solicitar confirmação de parada',
    decidir_confirmacao: 'Decidir confirmação manual', avaliar_permanencia: 'Avaliar permanência na parada',
  }, { escopos: [adm, admUnidades, admVinculado], sensivel: true }],
  ['odometro', '/evidencias-odometro', execucaoFrotas, {
    consultar: 'Consultar evidências de odômetro', enviar: 'Enviar evidência de odômetro',
    consultar_configuracao: 'Consultar configuração de evidências',
  }],
  ['odometro', '/evidencias-odometro', gestaoFrotas, {
    consultar_arquivo: 'Consultar arquivo da evidência',
    consultar_excecoes: 'Consultar exceções', decidir_excecao: 'Decidir exceção de evidência',
  }, { sensivel: true }],
  ['odometro', 'POST /evidencias-odometro/excecoes', {
    [motoristaFrota]: [admVinculado], [motoristaSvo]: [svoVinculado],
  }, { solicitar_excecao: 'Solicitar dispensa de evidência' }],
  ['usuarios', '/usuarios', adminGlobal, {
    consultar: 'Consultar usuários', criar: 'Criar usuário', editar: 'Editar usuário',
    redefinir_senha: 'Redefinir senha', alterar_atividade: 'Alterar estado da conta',
  }],
  ['classes', 'contrato da SCRUM-417', adminGlobal, {
    consultar_catalogo: 'Consultar catálogo', consultar: 'Consultar classes', criar: 'Criar classe',
    duplicar: 'Duplicar classe', editar: 'Editar classe e suas concessões',
    arquivar: 'Desativar ou arquivar classe', atribuir: 'Atribuir classe a usuário',
  }],
  ['classes', 'contrato da SCRUM-417', adminGlobal, { delegar: 'Conceder ou revogar delegação administrativa' }, { reservada: true }],
  ['unidades', 'GET /unidades', {
    ...adminGlobal, [solicitante]: [global], [gestorFrota]: [global], [gestorSvo]: [global],
    [motoristaFrota]: [global], [motoristaSvo]: [global],
  }, { consultar: 'Consultar unidades' }],
  ['unidades', '/unidades', adminGlobal, {
    consultar_localizacao: 'Consultar localização da unidade', editar_localizacao: 'Editar localização da unidade',
    consultar_historico: 'Consultar histórico da localização', consultar_gestores: 'Consultar gestores por unidade',
    associar_gestor: 'Associar gestor a unidade', remover_gestor: 'Remover associação de gestor',
  }],
  ['auditoria', 'GET /auditorias', adminGlobal, { consultar: 'Consultar trilha de auditoria' }, { sensivel: true }],
  ['notificacoes', '/notificacoes', todosProprio, {
    consultar: 'Consultar avisos próprios e contadores', marcar_lidas: 'Marcar avisos próprios como lidos',
    consultar_preferencias: 'Consultar preferências próprias', editar_preferencias: 'Editar preferências próprias',
    consultar_push: 'Consultar situação da assinatura push', assinar_push: 'Cadastrar assinatura push',
    cancelar_push: 'Cancelar assinatura push',
  }],
  ['notificacoes', 'GET /notificacoes/metricas', adminGlobal, { consultar_metricas: 'Consultar métricas de notificações' }, { reservada: true }],
];

async function preencher(knex) {
  const perfis = await knex('perfis_acesso').insert(classes.map(([codigo_legado, nome]) => ({
    codigo_legado, nome, descricao: nome,
  }))).returning(['id', 'codigo_legado']);
  const ids = new Map(perfis.map(({ id, codigo_legado }) => [codigo_legado, id]));

  for (const [modulo, origem, legados, acoes, opcoes = {}] of grupos) {
    const escopos = new Map();
    for (const e of [...Object.values(legados).flat(), ...(opcoes.escopos ?? [])]) {
      escopos.set(e.operacao + '/' + e.alcance, e);
    }
    const permissoes = await knex('permissoes').insert(Object.entries(acoes).map(([acao, nome]) => ({
      codigo: modulo + '.' + acao,
      modulo,
      nome,
      descricao: nome + ' (' + origem + ').',
      sensivel: opcoes.sensivel ?? false,
      reservada: opcoes.reservada ?? false,
      bloqueada: Object.keys(legados).length === 0,
    }))).returning('id');
    await knex('permissao_escopos').insert(permissoes.flatMap(({ id }) =>
      [...escopos.values()].map(e => ({ permissao_id: id, ...e })),
    ));
    const concessoes = permissoes.flatMap(({ id }) =>
      Object.entries(legados).flatMap(([codigo, lista]) => lista.map(e => ({
        perfil_acesso_id: ids.get(codigo), permissao_id: id, ...e,
      }))),
    );
    if (concessoes.length) await knex('perfil_permissoes').insert(concessoes);
  }
}

module.exports = { preencher };
