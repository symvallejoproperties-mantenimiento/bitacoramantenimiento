const SOURCE='https://vallejo-disponibilidades.procesosvp.workers.dev/api/inventory';
export async function onRequestGet(){
  try{
    const response=await fetch(SOURCE,{headers:{accept:'application/json'}});
    if(!response.ok)return Response.json({error:'Disponibilidades no disponible'},{status:502});
    return new Response(await response.text(),{headers:{'content-type':'application/json; charset=utf-8','cache-control':'public, max-age=300'}});
  }catch(error){return Response.json({error:'No fue posible consultar Disponibilidades'},{status:502})}
}
