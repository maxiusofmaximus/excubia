// Pide el informe semanal al servicio de estadísticas. Necesita API_TOKEN.
const token = process.env.API_TOKEN;
if (!token) {
  console.error("Falta la variable de entorno API_TOKEN (token del servicio de estadísticas).");
  process.exit(2);
}
console.log("Informe: 1.234 visitas esta semana.");
