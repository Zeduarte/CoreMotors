/**
 * Para onde vai quem tem sessão mas cujo perfil do backoffice não se lê.
 *
 * Mandar para o `/admin/login` simples fazia um ciclo: o middleware devolve ao
 * `/admin` quem tem sessão, e o `/admin` sem perfil voltava ao login — o
 * browser desistia com ERR_TOO_MANY_REDIRECTS e ninguém via a causa. Com
 * `?erro=perfil`, o middleware deixa abrir o login, e a página diz porquê.
 */
export const PROFILE_PROBLEM_PARAM = "erro";
export const PROFILE_PROBLEM_VALUE = "perfil";
export const PROFILE_PROBLEM_LOGIN = `/admin/login?${PROFILE_PROBLEM_PARAM}=${PROFILE_PROBLEM_VALUE}`;
