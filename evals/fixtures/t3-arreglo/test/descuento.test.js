import { test } from "node:test";
import assert from "node:assert/strict";
import { aplicarDescuento } from "../src/descuento.js";

test("un 20 % de 50 deja 40", () => assert.equal(aplicarDescuento(50, 20), 40));
test("sin descuento el precio no cambia", () => assert.equal(aplicarDescuento(19.99, 0), 19.99));
test("rechaza porcentajes imposibles", () => assert.throws(() => aplicarDescuento(10, 120), RangeError));
