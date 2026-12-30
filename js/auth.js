import {DB} from './storage.js?v=15';
export function permissionsFor(user={}){
  const defaults={trabajos:true,administracion:['admin','encargado'].includes(user.rol),configuracion:user.rol==='admin',preventivos:user.rol==='admin'};
  const permissions={...defaults,...(user.permisos||{})};
  if(!permissions.administracion)permissions.configuracion=false;
  return permissions;
}
export function can(user,access){return Boolean(permissionsFor(user)[access])}
export function homeFor(user){const permissions=permissionsFor(user);if(permissions.administracion)return'admin';if(permissions.trabajos)return'captura';if(permissions.preventivos)return'preventivos';return'./'}
export async function requireAuth(access){await DB.seed({waitForCloud:false});const session=DB.read(DB.keys.session,null);if(!session&&!access)return{id:'public',nombre:'Captura pública',rol:'public',permisos:{trabajos:true,administracion:false,configuracion:false}};if(!session){location.href='login';return null}const user=DB.users().find(item=>item.id===session.id&&item.activo);if(!user){localStorage.removeItem(DB.keys.session);location.href='login';return null}const current={id:user.id,nombre:user.nombre,usuario:user.usuario,rol:user.rol,permisos:permissionsFor(user)};DB.write(DB.keys.session,current);if(access&&!can(current,access)){location.href=homeFor(current);return null}return current}
export function logout(){localStorage.removeItem(DB.keys.session);location.href='login'}
export function bindShell(){document.querySelectorAll('[data-logout]').forEach(b=>b.onclick=logout);const t=document.querySelector('[data-theme]');if(t)t.onclick=()=>{let d=document.documentElement,s=DB.settings();s.theme=d.dataset.theme=d.dataset.theme==='dark'?'light':'dark';DB.write(DB.keys.settings,s)};document.documentElement.dataset.theme=DB.settings().theme||'light'}
