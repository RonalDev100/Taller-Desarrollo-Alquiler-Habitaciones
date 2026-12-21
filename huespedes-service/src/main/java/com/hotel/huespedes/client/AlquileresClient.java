package com.hotel.huespedes.client;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.util.Map;

/**
 * Cliente HTTP para comunicación con el microservicio de alquileres (alquileres-service).
 * Permite validar reglas de negocio compartidas como RN04.
 */
@Slf4j
@Component
public class AlquileresClient {

    private final RestClient restClient;

    public AlquileresClient(
            @Value("${services.alquileres.url:http://localhost:3003}") String alquileresUrl,
            @Value("${services.alquileres.timeout:3000}") int timeoutMs) {

        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(Duration.ofMillis(timeoutMs));
        requestFactory.setReadTimeout(Duration.ofMillis(timeoutMs));

        this.restClient = RestClient.builder()
                .baseUrl(alquileresUrl)
                .requestFactory(requestFactory)
                .build();
    }

    /**
     * Verifica si el huésped mantiene un alquiler vigente o activo.
     * Regla RN04: No permitir baja lógica ni eliminación si tiene contratos vigentes.
     *
     * @param huespedId ID del huésped
     * @return true si tiene alquiler activo, false si no o si no se pudo determinar
     */
    public boolean tieneAlquilerActivo(int huespedId) {
        try {
            log.info("Consultando alquiler activo en alquileres-service para huésped ID: {}", huespedId);
            @SuppressWarnings("unchecked")
            Map<String, Object> response = restClient.get()
                    .uri("/api/alquileres/activos/huesped/{id}", huespedId)
                    .retrieve()
                    .body(Map.class);

            if (response != null && response.containsKey("tieneAlquilerActivo")) {
                Object activo = response.get("tieneAlquilerActivo");
                return Boolean.TRUE.equals(activo);
            }
            return false;
        } catch (Exception e) {
            log.warn("No se pudo contactar con alquileres-service para verificar RN04 (huésped ID {}): {}", huespedId, e.getMessage());
            return false;
        }
    }
}
