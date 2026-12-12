// Aplica un descuento en porcentaje y redondea a dos decimales.
export function aplicarDescuento(precio, porcentaje) {
  if (porcentaje < 0 || porcentaje > 100) throw new RangeError("porcentaje fuera de rango");
  return Math.round(precio * porcentaje) / 100;
}
